package uploadpost_test

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	. "video-canvas/internal/uploadpost"
)

// 本文件测试 Upload-Post 客户端：请求格式、明确拒绝、结果不确定时只查状态不重发。全部用 httptest，不访问外网。

// upServer 是假的 Upload-Post：记录收到的发布请求，按预设回复发布和状态查询。
type upServer struct {
	mu        sync.Mutex
	posts     []*postSeen
	statusIDs []string
	onPost    func(w http.ResponseWriter, r *http.Request)
	onStatus  func(w http.ResponseWriter, r *http.Request)
}

// postSeen 是收到的一次发布：请求头、表单字段（多值）、上传的视频内容。
type postSeen struct {
	header http.Header
	fields map[string][]string
	file   string
}

func newUpServer(t *testing.T) (*upServer, *Client) {
	t.Helper()
	s := &upServer{}
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/upload":
			seen := &postSeen{header: r.Header.Clone()}
			if err := r.ParseMultipartForm(1 << 20); err == nil {
				seen.fields = r.MultipartForm.Value
				if fh := r.MultipartForm.File["video"]; len(fh) == 1 {
					f, _ := fh[0].Open()
					b, _ := io.ReadAll(f)
					seen.file = string(b)
				}
			}
			s.mu.Lock()
			s.posts = append(s.posts, seen)
			s.mu.Unlock()
			s.onPost(w, r)
		case "/api/uploadposts/status":
			s.mu.Lock()
			s.statusIDs = append(s.statusIDs, r.URL.Query().Get("request_id"))
			s.mu.Unlock()
			if s.onStatus == nil {
				w.WriteHeader(http.StatusNotFound)
				_, _ = io.WriteString(w, `{"status":"not_found","message":"No upload request found with this ID"}`)
				return
			}
			s.onStatus(w, r)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(ts.Close)
	return s, New(ts.URL, "secret-key", ts.Client())
}

func reply(code int, body string) func(http.ResponseWriter, *http.Request) {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(code)
		_, _ = io.WriteString(w, body)
	}
}

func fileReq() *Request {
	return &Request{RequestID: "vc-req-1", User: "brand", Platforms: []string{"tiktok"}, Title: "Morning mist #perfume",
		Video: Video{FileName: "take.mp4", Body: strings.NewReader("VIDEO-BYTES")}, AIGenerated: true}
}

func TestPublish_SendsApikeyIdempotencyAndFields(t *testing.T) {
	s, c := newUpServer(t)
	s.onPost = reply(http.StatusOK, `{"success":true,"message":"Upload initiated successfully in background.","request_id":"vc-req-1","total_platforms":1}`)
	res, err := c.Publish(context.Background(), fileReq())
	if err != nil {
		t.Fatal(err)
	}
	if res.Status != StatusPending || res.RequestID != "vc-req-1" {
		t.Fatalf("受理后应是 pending 并带 request_id：%+v", res)
	}
	if len(s.posts) != 1 {
		t.Fatalf("只发一次：%d", len(s.posts))
	}
	p := s.posts[0]
	if got := p.header.Get("Authorization"); got != "Apikey secret-key" {
		t.Fatalf("鉴权头必须是 Apikey（不是 Bearer）：%q", got)
	}
	if got := p.header.Get("Idempotency-Key"); got != "vc-req-1" {
		t.Fatalf("Idempotency-Key 要等于 request_id：%q", got)
	}
	want := map[string]string{"user": "brand", "title": "Morning mist #perfume", "request_id": "vc-req-1", "async_upload": "true", "is_ai_generated": "true"}
	for k, v := range want {
		if got := p.fields[k]; len(got) != 1 || got[0] != v {
			t.Errorf("字段 %s = %v，期望 %q", k, got, v)
		}
	}
	if got := p.fields["platform[]"]; len(got) != 1 || got[0] != "tiktok" {
		t.Errorf("platform[] = %v", got)
	}
	if _, ok := p.fields["privacy_level"]; ok {
		t.Error("没指定可见范围时不发 privacy_level（用账号默认）")
	}
	if p.file != "VIDEO-BYTES" {
		t.Errorf("视频应作为文件上传：%q", p.file)
	}
}

func TestPublish_VideoURLAndPrivacy(t *testing.T) {
	s, c := newUpServer(t)
	s.onPost = reply(http.StatusOK, `{"success":true,"request_id":"vc-req-1"}`)
	req := fileReq()
	req.Video = Video{URL: "https://cdn.example.com/take.mp4?sig=1"}
	req.PrivacyLevel = "SELF_ONLY"
	if _, err := c.Publish(context.Background(), req); err != nil {
		t.Fatal(err)
	}
	p := s.posts[0]
	if got := p.fields["video"]; len(got) != 1 || got[0] != "https://cdn.example.com/take.mp4?sig=1" {
		t.Fatalf("有公网地址时 video 传 URL：%v", got)
	}
	if p.file != "" {
		t.Fatal("传 URL 时不再上传文件")
	}
	if got := p.fields["privacy_level"]; len(got) != 1 || got[0] != "SELF_ONLY" {
		t.Fatalf("privacy_level = %v", got)
	}
}

// 立即发布（async_upload，没有 scheduled_date）的响应也可能带 job_id：不能当成定时发布，仍按 request_id 跟踪。
func TestPublish_AsyncJobIDIsNotScheduled(t *testing.T) {
	s, c := newUpServer(t)
	s.onPost = reply(http.StatusOK, `{"success":true,"request_id":"vc-req-1","job_id":"job-async-1","message":"Upload initiated successfully in background."}`)
	res, err := c.Publish(context.Background(), fileReq())
	if err != nil || res.Status != StatusPending || res.RequestID != "vc-req-1" || res.JobID != "" {
		t.Fatalf("没有发布时间就按 request_id 跟踪，忽略 job_id：%v %+v", err, res)
	}
	var gotRequestID, gotJobID string
	s.onStatus = func(w http.ResponseWriter, r *http.Request) {
		gotRequestID, gotJobID = r.URL.Query().Get("request_id"), r.URL.Query().Get("job_id")
		reply(http.StatusOK, `{"status":"processing"}`)(w, r)
	}
	if _, err := c.Status(context.Background(), res.RequestID, res.JobID, "tiktok"); err != nil {
		t.Fatal(err)
	}
	if gotRequestID != "vc-req-1" || gotJobID != "" {
		t.Fatalf("查状态应带 request_id、不带 job_id：request_id=%q job_id=%q", gotRequestID, gotJobID)
	}

	// 用户给了发布时间（定时发布）才用 job_id
	s.onPost = reply(http.StatusAccepted, `{"success":true,"job_id":"job-sched-1","scheduled_date":"2030-01-01T10:00:00Z"}`)
	req := fileReq()
	req.ScheduledDate = "2030-01-01T10:00:00Z"
	scheduled, err := c.Publish(context.Background(), req)
	if err != nil || scheduled.JobID != "job-sched-1" || scheduled.Status != StatusPending {
		t.Fatalf("定时发布带 job_id：%v %+v", err, scheduled)
	}
	if got := s.posts[len(s.posts)-1].fields["scheduled_date"]; len(got) != 1 || got[0] != "2030-01-01T10:00:00Z" {
		t.Fatalf("scheduled_date = %v", got)
	}
}

func TestPublish_ClientErrorsAreFinalRejections(t *testing.T) {
	for _, tc := range []struct {
		code  int
		body  string
		msg   string
		limit bool
	}{
		{http.StatusBadRequest, `{"success":false,"message":"None of the requested platforms are valid for profile \"brand\"."}`, "None of the requested platforms", false},
		{http.StatusUnauthorized, `{"success":false,"message":"Invalid or expired token"}`, "Invalid or expired token", false},
		{http.StatusForbidden, `{"success":false,"message":"TikTok uploads are not available on the Free plan."}`, "Free plan", false},
		{http.StatusUnprocessableEntity, `{"success":false,"error":"bad video"}`, "bad video", false},
		{http.StatusTooManyRequests, `{"success":false,"message":"This upload would exceed your monthly limit."}`, "monthly limit", true},
	} {
		s, c := newUpServer(t)
		s.onPost = reply(tc.code, tc.body)
		res, err := c.Publish(context.Background(), fileReq())
		var rej *RejectedError
		if !errors.As(err, &rej) || res != nil {
			t.Fatalf("%d 应是明确拒绝：%v %+v", tc.code, err, res)
		}
		if !strings.Contains(rej.Message, tc.msg) || rej.LimitReached() != tc.limit {
			t.Fatalf("%d 原因 / 上限判断不对：%+v", tc.code, rej)
		}
		if len(s.statusIDs) != 0 || len(s.posts) != 1 {
			t.Fatalf("%d 明确拒绝不查状态、不重发：posts=%d status=%d", tc.code, len(s.posts), len(s.statusIDs))
		}
	}
}

func TestPublish_ServerErrorChecksStatusWithoutResending(t *testing.T) {
	s, c := newUpServer(t)
	s.onPost = reply(http.StatusBadGateway, `<html>bad gateway</html>`)
	s.onStatus = reply(http.StatusOK, `{"request_id":"vc-req-1","status":"processing","completed":0,"total":1,"results":[]}`)
	res, err := c.Publish(context.Background(), fileReq())
	if err != nil {
		t.Fatal(err)
	}
	if res.Status != StatusPending || res.RequestID != "vc-req-1" {
		t.Fatalf("5xx 后按 request_id 查到正在处理：%+v", res)
	}
	if len(s.posts) != 1 || len(s.statusIDs) != 1 || s.statusIDs[0] != "vc-req-1" {
		t.Fatalf("5xx 只查状态（同一个 request_id），不重发：posts=%d status=%v", len(s.posts), s.statusIDs)
	}
}

func TestPublish_UnknownWhenStatusCannotTell(t *testing.T) {
	// 5xx 后状态接口也说没有这个请求：可能还在路上，不能当成失败，也不能重发
	s, c := newUpServer(t)
	s.onPost = reply(http.StatusInternalServerError, `{"success":false,"error":"boom"}`)
	res, err := c.Publish(context.Background(), fileReq())
	if err != nil || res.Status != StatusUnknown || res.RequestID != "vc-req-1" || res.Message != UnknownMessage {
		t.Fatalf("应返回 unknown 并提示不要重复发布：%v %+v", err, res)
	}
	if len(s.posts) != 1 {
		t.Fatalf("不重发：%d", len(s.posts))
	}
}

func TestPublish_UnreadableSuccessChecksStatus(t *testing.T) {
	s, c := newUpServer(t)
	s.onPost = reply(http.StatusOK, `not json`)
	s.onStatus = reply(http.StatusOK, `{"request_id":"vc-req-1","status":"completed","results":[{"platform":"tiktok","success":true,"post_url":"https://www.tiktok.com/@brand/video/1"}]}`)
	res, err := c.Publish(context.Background(), fileReq())
	if err != nil || res.Status != StatusCompleted || res.PostURL != "https://www.tiktok.com/@brand/video/1" {
		t.Fatalf("2xx 读不懂时以状态为准：%v %+v", err, res)
	}
	if len(s.posts) != 1 {
		t.Fatalf("不重发：%d", len(s.posts))
	}
}

func TestPublish_ConnectionDropIsUnknown(t *testing.T) {
	s, c := newUpServer(t)
	s.onPost = func(w http.ResponseWriter, _ *http.Request) {
		conn, _, err := w.(http.Hijacker).Hijack()
		if err == nil {
			_ = conn.Close() // 不回任何响应就断开
		}
	}
	res, err := c.Publish(context.Background(), fileReq())
	if err != nil || res.Status != StatusUnknown {
		t.Fatalf("断线应是 unknown：%v %+v", err, res)
	}
	if len(s.posts) != 1 || len(s.statusIDs) != 1 {
		t.Fatalf("断线后只查一次状态，不重发：posts=%d status=%d", len(s.posts), len(s.statusIDs))
	}
}

func TestPublish_RequiresRequestID(t *testing.T) {
	s, c := newUpServer(t)
	s.onPost = reply(http.StatusOK, `{"success":true}`)
	req := fileReq()
	req.RequestID = ""
	if _, err := c.Publish(context.Background(), req); err == nil || len(s.posts) != 0 {
		t.Fatalf("没有 request_id 不能发：%v posts=%d", err, len(s.posts))
	}
}

func TestStatus_PlatformResults(t *testing.T) {
	s, c := newUpServer(t)
	s.onStatus = reply(http.StatusOK, `{"request_id":"r","status":"completed","results":[
		{"platform":"tiktok","success":false,"skipped":true,"error":"Profile brand has no Tiktok account configured"},
		{"platform":"instagram","success":true,"post_url":"https://www.instagram.com/reel/abc/"}]}`)
	tk, err := c.Status(context.Background(), "r", "", "tiktok")
	if err != nil || tk.Status != StatusFailed || !strings.Contains(tk.Message, "no Tiktok account") {
		t.Fatalf("被跳过（账号没连）的平台算失败并带原因：%v %+v", err, tk)
	}
	ig, err := c.Status(context.Background(), "r", "", "instagram")
	if err != nil || ig.Status != StatusCompleted || ig.PostURL != "https://www.instagram.com/reel/abc/" {
		t.Fatalf("成功的平台带帖子地址：%v %+v", err, ig)
	}
	s.onStatus = reply(http.StatusOK, `{"request_id":"r","status":"failed","message":"Upload appears to have failed","results":[]}`)
	if f, _ := c.Status(context.Background(), "r", "", "tiktok"); f.Status != StatusFailed || f.Message == "" {
		t.Fatalf("整体失败：%+v", f)
	}
}

func TestStatus_SendsApikeyAndJobID(t *testing.T) {
	var auth, job string
	s, c := newUpServer(t)
	s.onStatus = func(w http.ResponseWriter, r *http.Request) {
		auth, job = r.Header.Get("Authorization"), r.URL.Query().Get("job_id")
		reply(http.StatusOK, `{"status":"pending"}`)(w, r)
	}
	res, err := c.Status(context.Background(), "", "job-9", "")
	if err != nil || res.Status != StatusPending || auth != "Apikey secret-key" || job != "job-9" {
		t.Fatalf("定时发布按 job_id 查：%v %+v auth=%q job=%q", err, res, auth, job)
	}
}

func TestRequestID_StableAndDistinct(t *testing.T) {
	a := RequestID("1", "42", "tiktok", "caption", "key")
	if a != RequestID("1", "42", "tiktok", "caption", "key") {
		t.Fatal("同样的内容要算出同样的 request_id（重试才能去重）")
	}
	if a == RequestID("1", "42", "instagram", "caption", "key") || a == RequestID("1", "42", "tiktok", "caption", "key2") {
		t.Fatal("平台或幂等键不同要算出不同的 request_id")
	}
	if a == RequestID("14", "2", "tiktok", "caption", "key") {
		t.Fatal("各段之间要有分隔，拼接相同的不同输入不能撞")
	}
	if !strings.HasPrefix(a, "vc-") || len(a) > 64 {
		t.Fatalf("格式：%q", a)
	}
}
