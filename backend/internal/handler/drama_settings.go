package handler

import (
	"errors"
	"io"
	"mime/multipart"
	"net"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gin-gonic/gin/binding"
	"go.uber.org/zap"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/i18n"
	"video-canvas/internal/pkg/logger"
	"video-canvas/internal/pkg/response"
	"video-canvas/internal/service"
)

// dramaPreflightTimeout 是原文预检允许读完请求的总时长；写响应在这个期限上再加。
// 服务端全局 ReadTimeout 只有 10 秒，几 MB 的原文在慢速上传下读不完：读超时会让 multipart 解析失败，
// 前端只看到一个笼统的 10001「请求参数格式错误」。这里放宽到 10 分钟，与素材上传同一档。
// 读和写必须留出间隔：同一个时刻截止时，读超时后写响应也超时，客户端连 67002 都收不到，只剩 unexpected EOF。
const (
	dramaPreflightTimeout    = 10 * time.Minute
	dramaPreflightWriteSlack = 30 * time.Second
)

// Preflight 接收文件或正文，返回目录和二十四小时来源 token。
func (h *DramaHandler) Preflight(c *gin.Context) {
	// 1. 放宽本次请求的读写超时：全局 ReadTimeout 10 秒读不完大原文，WriteTimeout 60 秒也装不下体裁识别 + 估价。
	relaxPreflightDeadlines(c)

	// 2. 限制请求体大小；超限时读取返回 *http.MaxBytesError，单独给一句明确的话，不落进笼统的参数错误。
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxDramaMultipartBytes)
	// 已声明 Content-Length 且超过 64MB 时不读正文，直接给一句明确的话；
	// 分块传输等拿不到长度的仍交给 MaxBytesReader 与 multipart 解析兜底。
	if c.Request.ContentLength > maxDramaMultipartBytes {
		response.Fail(c, errcode.ErrDramaSourceInvalid.WithText("errors.drama.uploadTooLarge", "上传的原文超过 64MB 上限", nil))
		return
	}
	var req service.DramaPreflightInput
	if err := c.ShouldBindWith(&req, binding.FormMultipart); err != nil {
		response.Fail(c, preflightBindErr(err, i18n.FromRequest(c.Request)))
		return
	}
	if c.Request.MultipartForm != nil {
		defer func() { _ = c.Request.MultipartForm.RemoveAll() }()
		files := c.Request.MultipartForm.File["file"]
		if len(files) > 1 {
			response.Fail(c, errcode.ErrInvalidParams.WithMsg("每次只可上传一个原文文件"))
			return
		}
		if len(files) == 1 {
			file, err := files[0].Open()
			if err != nil {
				response.Fail(c, errcode.ErrInvalidParams)
				return
			}
			defer file.Close()
			req.Filename = files[0].Filename
			req.Data, err = io.ReadAll(file)
			if err != nil {
				response.Fail(c, errcode.ErrInvalidParams)
				return
			}
		}
	}
	v, err := h.svc.Preflight(c.Request.Context(), currentUserID(c), &req)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, v)
}

// relaxPreflightDeadlines 放宽本次请求的读写超时：读到期后还要有时间把错误响应写回去，所以写截止额外放宽。
// 测试用的 ResponseRecorder 等不支持时返回 ErrNotSupported，忽略即可。
func relaxPreflightDeadlines(c *gin.Context) {
	rc := http.NewResponseController(c.Writer)
	deadline := time.Now().Add(dramaPreflightTimeout)
	if err := rc.SetReadDeadline(deadline); err != nil && !errors.Is(err, http.ErrNotSupported) {
		logger.Warn("放宽原文预检读超时失败", zap.Error(err))
	}
	if err := rc.SetWriteDeadline(deadline.Add(dramaPreflightWriteSlack)); err != nil && !errors.Is(err, http.ErrNotSupported) {
		logger.Warn("放宽原文预检写超时失败", zap.Error(err))
	}
}

// preflightBindErr 把上传读失败翻成用户能看懂的话：请求体超过 64MB（含 multipart.ErrMessageTooLarge，
// 非文件字段读超限时 Gin 返回的是它而不是 *http.MaxBytesError）、上传中断（读超时）各给一句，
// 其余（字段校验、类型错误）沿用通用的参数错误翻译。
func preflightBindErr(err error, locale string) *errcode.Error {
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		return errcode.ErrDramaSourceInvalid.WithText("errors.drama.uploadTooLarge", "上传的原文超过 64MB 上限", nil)
	}
	if errors.Is(err, multipart.ErrMessageTooLarge) {
		return errcode.ErrDramaSourceInvalid.WithText("errors.drama.uploadTooLarge", "上传的原文超过 64MB 上限", nil)
	}
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return errcode.ErrDramaSourceInvalid.WithText("errors.drama.uploadTimeout", "原文上传中断或超时，请检查网络后重试", nil)
	}
	return bindErr(err, locale)
}

// EstimateSource 在草稿上重算模型、类型、时长和范围的自动部分估价。
func (h *DramaHandler) EstimateSource(c *gin.Context) {
	var req model.DramaSourceEstimateReq
	if !BindJSON(c, &req) {
		return
	}
	v, err := h.svc.EstimateSource(c.Request.Context(), currentUserID(c), c.Param("token"), &req)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, v)
}

// PromptTemplates 只返回可替换正文，不返回固定协议。
func (h *DramaHandler) PromptTemplates(c *gin.Context) {
	items, err := h.svc.PromptTemplates(c.Request.Context())
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, gin.H{"items": items})
}

// ListPrompts 返回本人提示词，包括可编辑正文。
func (h *DramaHandler) ListPrompts(c *gin.Context) {
	var req struct {
		Step string `form:"step" binding:"omitempty,oneof=plan scripts assets asset_prompts video board"`
	}
	if !BindQuery(c, &req) {
		return
	}
	items, err := h.svc.ListPrompts(c.Request.Context(), currentUserID(c), req.Step)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, gin.H{"items": items})
}

// CreatePrompt 创建个人可复用提示词正文。
func (h *DramaHandler) CreatePrompt(c *gin.Context) {
	var req model.SaveDramaPromptReq
	if !BindJSON(c, &req) {
		return
	}
	v, err := h.svc.SavePrompt(c.Request.Context(), currentUserID(c), 0, &req)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.Created(c, v)
}

// UpdatePrompt 带 revision 覆盖本人提示词。
func (h *DramaHandler) UpdatePrompt(c *gin.Context) {
	id, ok := CanvasPathID(c)
	if !ok {
		return
	}
	var req model.SaveDramaPromptReq
	if !BindJSON(c, &req) {
		return
	}
	v, err := h.svc.SavePrompt(c.Request.Context(), currentUserID(c), id, &req)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, v)
}

// DeletePrompt 删除本人提示词，不影响项目和任务快照。
func (h *DramaHandler) DeletePrompt(c *gin.Context) {
	id, ok := CanvasPathID(c)
	if !ok {
		return
	}
	if err := h.svc.DeletePrompt(c.Request.Context(), currentUserID(c), id); err != nil {
		response.Fail(c, err)
		return
	}
	response.NoContent(c)
}

// Skills 返回管理员打开了本环节、且有生效版本的技能（与画布 Agent 开关无关）。
func (h *DramaHandler) Skills(c *gin.Context) {
	var req struct {
		Step string `form:"step" binding:"required,oneof=plan scripts assets asset_prompts video"`
	}
	if !BindQuery(c, &req) {
		return
	}
	items, err := h.svc.Skills(c.Request.Context(), req.Step)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, gin.H{"items": items})
}

// Units 返回原文单元目录。
func (h *DramaHandler) Units(c *gin.Context) {
	id, ok := CanvasPathID(c)
	if !ok {
		return
	}
	var req struct {
		From int `form:"from" binding:"min=0"`
		To   int `form:"to" binding:"min=0"`
	}
	if !BindQuery(c, &req) {
		return
	}
	if req.To > 0 && req.To < req.From {
		response.Fail(c, errcode.ErrInvalidParams)
		return
	}
	items, err := h.svc.Units(c.Request.Context(), currentUserID(c), id, max(1, req.From), req.To, false)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, gin.H{"items": items})
}

// Unit 返回指定单元的完整原文。
func (h *DramaHandler) Unit(c *gin.Context) {
	id, no, ok := dramaEpisodePath(c)
	if !ok {
		return
	}
	items, err := h.svc.Units(c.Request.Context(), currentUserID(c), id, no, no, true)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, items[0])
}
