// Package uploadpost 是 Upload-Post（https://www.upload-post.com）发布接口的客户端：把成片发到 TikTok、Instagram Reels 等平台。
// 接口文档：https://docs.upload-post.com/api/upload-video 、https://docs.upload-post.com/api/upload-status 。
//
// 发布不能重试出第二条：每次发布都带调用方给的 request_id（同时作为 Idempotency-Key），
// 只有 400 / 401 / 403 / 422 / 429 算对方明确拒绝；5xx、断网、读不懂的 2xx 都先按同一个 request_id 查状态，
// 查不出来就返回 StatusUnknown，由调用方提示「不要重复发布」，而不是自己再发一次。
package uploadpost

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"strings"
	"time"

	"video-canvas/internal/pkg/outbound"
)

// DefaultBaseURL 是 Upload-Post 的接口地址。
const DefaultBaseURL = "https://api.upload-post.com"

// 发布结果的状态（已归一化，Upload-Post 的 queued / processing / in_progress 都算 pending）。
const (
	StatusPending   = "pending"   // 已受理，还在发
	StatusCompleted = "completed" // 发布成功
	StatusFailed    = "failed"    // 发布失败
	StatusUnknown   = "unknown"   // 结果未知：可能已经发出，不要重复发布，稍后查状态
)

// UnknownMessage 是结果未知时给用户的提示。
const UnknownMessage = "发布结果未知：可能已经发出，请不要重复发布，稍后查看发布状态"

// RejectedError 是 Upload-Post 明确拒绝的发布（4xx）：没有发出去，改好再发不会重复。
type RejectedError struct {
	Status  int    // HTTP 状态码；429 是套餐的发布上限
	Message string // Upload-Post 返回的原因
}

func (e *RejectedError) Error() string {
	return fmt.Sprintf("upload-post 拒绝发布（%d）：%s", e.Status, e.Message)
}

// LimitReached 判断是不是套餐的发布上限（429）。
func (e *RejectedError) LimitReached() bool { return e.Status == http.StatusTooManyRequests }

// Video 是要发布的视频：URL 非空时让 Upload-Post 自己去拉，否则把 Body 作为文件上传。
type Video struct {
	URL      string
	FileName string
	Body     io.Reader
}

// Request 是一次发布。
type Request struct {
	RequestID     string   // 调用方生成的幂等标识，同一次发布的重试必须相同
	User          string   // Upload-Post 里的 profile 名
	Platforms     []string // 如 tiktok、instagram
	Title         string   // 文案（TikTok / Instagram 的 caption）
	Video         Video
	AIGenerated   bool   // 标注为 AI 生成内容（is_ai_generated，各平台通用的别名）
	PrivacyLevel  string // TikTok 可见范围，如 SELF_ONLY；为空用账号默认
	ScheduledDate string // ISO-8601，为空立即发布
	Timezone      string // IANA 时区，配合 ScheduledDate
}

// Result 是发布或查询的结果。
type Result struct {
	RequestID string `json:"request_id"`
	JobID     string `json:"job_id,omitempty"` // 只有定时发布才有：按它查状态；立即发布为空，按 request_id 查
	Status    string `json:"status"`
	Message   string `json:"message,omitempty"`
	PostURL   string `json:"post_url,omitempty"`
}

// Client 是 Upload-Post 客户端。
type Client struct {
	baseURL string
	apiKey  string
	http    *http.Client
}

// New 创建客户端；baseURL 为空用 DefaultBaseURL，hc 为空用统一出站客户端（记日志，鉴权头自动遮掉）。
func New(baseURL, apiKey string, hc *http.Client) *Client {
	if baseURL == "" {
		baseURL = DefaultBaseURL
	}
	if hc == nil {
		hc = outbound.Client("uploadpost", &http.Client{Timeout: 5 * time.Minute})
	}
	return &Client{baseURL: strings.TrimRight(baseURL, "/"), apiKey: apiKey, http: hc}
}

// RequestID 由参与发布的内容算出稳定的 request_id：同样的内容算出同样的值，重试时 Upload-Post 据此去重。
func RequestID(parts ...string) string {
	h := sha256.New()
	for _, p := range parts {
		h.Write([]byte(p))
		h.Write([]byte{0})
	}
	return "vc-" + hex.EncodeToString(h.Sum(nil))[:32]
}

// Publish 发布一条视频（async_upload）。
// 返回 *RejectedError 表示对方明确拒绝；其余失败（5xx、断网、读不懂的响应）都会先查状态，查不出就返回 StatusUnknown，error 为 nil。
func (c *Client) Publish(ctx context.Context, req *Request) (*Result, error) {
	if req.RequestID == "" {
		return nil, errors.New("upload-post: 缺少 request_id")
	}
	resp, err := c.send(ctx, req)
	if err != nil {
		// 1. 请求没有拿到响应（断网、超时）：可能已经发出，按 request_id 查
		return c.lookup(ctx, req.RequestID), nil
	}
	defer resp.Body.Close()
	body, readErr := io.ReadAll(io.LimitReader(resp.Body, 1<<20))

	// 2. 明确拒绝：参数、鉴权、套餐（含 429 上限）问题，没有发出去
	if isRejection(resp.StatusCode) {
		return nil, &RejectedError{Status: resp.StatusCode, Message: messageOf(body, resp.Status)}
	}
	// 3. 其余非 2xx（5xx、网关超时等）：结果不确定，查状态
	if resp.StatusCode < 200 || resp.StatusCode > 299 || readErr != nil {
		return c.lookup(ctx, req.RequestID), nil
	}
	// 4. 2xx 但读不懂（或没写 success: true）：同样不能当成失败，查状态
	var out struct {
		Success   *bool  `json:"success"`
		RequestID string `json:"request_id"`
		JobID     string `json:"job_id"`
		Message   string `json:"message"`
	}
	if json.Unmarshal(body, &out) != nil || out.Success == nil || !*out.Success {
		return c.lookup(ctx, req.RequestID), nil
	}
	res := &Result{RequestID: req.RequestID, Status: StatusPending, Message: out.Message}
	if out.RequestID != "" {
		res.RequestID = out.RequestID
	}
	// 5. 异步上传的响应也可能带 job_id：只有带了发布时间（定时发布）才按 job_id 跟踪，否则一律按 request_id 查状态
	if req.ScheduledDate != "" {
		res.JobID = out.JobID
	}
	return res, nil
}

// Status 按 request_id（或定时发布的 job_id）查询发布状态。
// platform 非空时只看这个平台的结果：它被跳过（账号没连）算失败，并带上对方给的原因。
func (c *Client) Status(ctx context.Context, requestID, jobID, platform string) (*Result, error) {
	q := url.Values{}
	if jobID != "" {
		q.Set("job_id", jobID)
	} else {
		q.Set("request_id", requestID)
	}
	hreq, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+"/api/uploadposts/status?"+q.Encode(), nil)
	if err != nil {
		return nil, err
	}
	hreq.Header.Set("Authorization", "Apikey "+c.apiKey)
	resp, err := c.http.Do(hreq)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("upload-post 查询状态返回 %d：%s", resp.StatusCode, messageOf(body, resp.Status))
	}
	return parseStatus(body, requestID, jobID, platform)
}

// lookup 在发布结果不确定时按 request_id 查一次状态；查不到或查询失败都返回 StatusUnknown，绝不重发。
func (c *Client) lookup(ctx context.Context, requestID string) *Result {
	res, err := c.Status(ctx, requestID, "", "")
	if err != nil || res.Status == StatusUnknown {
		return &Result{RequestID: requestID, Status: StatusUnknown, Message: UnknownMessage}
	}
	return res
}

// send 以 multipart 流式上传（不把视频整份读进内存）。
func (c *Client) send(ctx context.Context, req *Request) (*http.Response, error) {
	pr, pw := io.Pipe()
	mw := multipart.NewWriter(pw)
	go func() { pw.CloseWithError(writeForm(mw, req)) }()

	hreq, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+"/api/upload", pr)
	if err != nil {
		_ = pr.Close()
		return nil, err
	}
	hreq.Header.Set("Authorization", "Apikey "+c.apiKey)
	hreq.Header.Set("Idempotency-Key", req.RequestID)
	hreq.Header.Set("Content-Type", mw.FormDataContentType())
	resp, err := c.http.Do(hreq)
	if err != nil {
		_ = pr.Close()
	}
	return resp, err
}

// writeForm 写 multipart 表单，写完关闭 writer。
func writeForm(mw *multipart.Writer, req *Request) error {
	fields := [][2]string{{"user", req.User}, {"title", req.Title}, {"request_id", req.RequestID}, {"async_upload", "true"}}
	for _, p := range req.Platforms {
		fields = append(fields, [2]string{"platform[]", p})
	}
	if req.AIGenerated {
		fields = append(fields, [2]string{"is_ai_generated", "true"})
	}
	optional := [][2]string{{"privacy_level", req.PrivacyLevel}, {"scheduled_date", req.ScheduledDate}, {"timezone", req.Timezone}}
	for _, f := range optional {
		if f[1] != "" {
			fields = append(fields, f)
		}
	}
	if req.Video.URL != "" {
		fields = append(fields, [2]string{"video", req.Video.URL})
	}
	for _, f := range fields {
		if err := mw.WriteField(f[0], f[1]); err != nil {
			return err
		}
	}
	if req.Video.URL == "" {
		name := req.Video.FileName
		if name == "" {
			name = "video.mp4"
		}
		part, err := mw.CreateFormFile("video", name)
		if err != nil {
			return err
		}
		if req.Video.Body == nil {
			return errors.New("upload-post: 缺少视频")
		}
		if _, err := io.Copy(part, req.Video.Body); err != nil {
			return err
		}
	}
	return mw.Close()
}

// isRejection 判断是不是对方明确拒绝：只有这几种状态码能确定没有发出去。
func isRejection(code int) bool {
	switch code {
	case http.StatusBadRequest, http.StatusUnauthorized, http.StatusForbidden, http.StatusUnprocessableEntity, http.StatusTooManyRequests:
		return true
	}
	return false
}

// platformResult 是状态里单个平台的结果。
type platformResult struct {
	Platform     string `json:"platform"`
	Success      bool   `json:"success"`
	Status       string `json:"status"`
	Message      string `json:"message"`
	Error        string `json:"error"`
	ErrorMessage string `json:"error_message"`
	PostURL      string `json:"post_url"`
	URL          string `json:"url"`
	Skipped      bool   `json:"skipped"`
}

// parseStatus 把状态接口的响应归一成 Result；读不懂时返回 StatusUnknown。
func parseStatus(body []byte, requestID, jobID, platform string) (*Result, error) {
	var out struct {
		Status  string           `json:"status"`
		Message string           `json:"message"`
		Results []platformResult `json:"results"`
	}
	res := &Result{RequestID: requestID, JobID: jobID, Status: StatusUnknown}
	if json.Unmarshal(body, &out) != nil {
		return res, nil
	}
	res.Message = out.Message
	switch out.Status {
	case "completed":
		res.Status = StatusCompleted
	case "failed":
		res.Status = StatusFailed
	case "pending", "queued", "processing", "in_progress":
		res.Status = StatusPending
	}
	for _, r := range out.Results {
		if platform != "" && r.Platform != platform {
			continue
		}
		res.PostURL = firstNonEmpty(r.PostURL, r.URL)
		if r.Skipped || (r.Status == "failed") || (res.Status == StatusCompleted && !r.Success) {
			res.Status = StatusFailed
			res.Message = firstNonEmpty(r.ErrorMessage, r.Error, r.Message, res.Message)
		}
	}
	return res, nil
}

// messageOf 取响应里的原因（message / error），都没有用 fallback。
func messageOf(body []byte, fallback string) string {
	var out struct {
		Message string `json:"message"`
		Error   string `json:"error"`
	}
	if json.Unmarshal(body, &out) == nil {
		if m := firstNonEmpty(out.Message, out.Error); m != "" {
			return m
		}
	}
	return fallback
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if v != "" {
			return v
		}
	}
	return ""
}
