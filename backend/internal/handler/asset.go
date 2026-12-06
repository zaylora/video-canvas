package handler

import (
	"errors"
	"io"
	"net/http"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/logger"
	"video-canvas/internal/pkg/response"
	"video-canvas/internal/provider"
	"video-canvas/internal/service"
)

const (
	// assetFormField 是前端上传时 multipart 里文件字段的名字（web/src/api/asset 里的 formData.append('file', ...)）。
	assetFormField = "file"
	// assetMultipartOverhead 是请求体上限在文件大小之外预留的 multipart 边界与其他字段开销。
	assetMultipartOverhead = 1 << 20
	// assetUploadTimeout 是单次上传允许的读写总时长。
	// 服务端全局 ReadTimeout 只有 10 秒，大文件一定会被掐断，所以上传路由单独放宽。
	assetUploadTimeout = 10 * time.Minute
)

type AssetHandler struct {
	svc *service.AssetService
}

func NewAssetHandler(svc *service.AssetService) *AssetHandler {
	return &AssetHandler{svc: svc}
}

// 上传素材：multipart/form-data，文件字段名为 file，响应为素材视图。
func (h *AssetHandler) Upload(c *gin.Context) {
	if !limitAssetUpload(c, h.svc.MaxUpload()) {
		return
	}
	file, err := readAssetUpload(c)
	if err != nil {
		response.Fail(c, err)
		return
	}
	view, err := h.svc.Upload(c.Request.Context(), currentUserID(c), file)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, view)
}

func limitAssetUpload(c *gin.Context, maxBytes int64) bool {
	// 1. 放宽本次请求的读写超时（全局 ReadTimeout/WriteTimeout 对大文件上传太短）。
	//    测试用的 ResponseRecorder 等不支持时会返回 ErrNotSupported，忽略即可
	rc := http.NewResponseController(c.Writer)
	deadline := time.Now().Add(assetUploadTimeout)
	if err := rc.SetReadDeadline(deadline); err != nil && !errors.Is(err, http.ErrNotSupported) {
		logger.Warn("放宽上传读超时失败", zap.Error(err))
	}
	if err := rc.SetWriteDeadline(deadline); err != nil && !errors.Is(err, http.ErrNotSupported) {
		logger.Warn("放宽上传写超时失败", zap.Error(err))
	}

	// 2. 限制请求体大小：超过上限时读取会返回 *http.MaxBytesError，并让服务端关闭连接；
	//    声明的 Content-Length 已经超限就不必读了
	maxBody := maxBytes + assetMultipartOverhead
	if c.Request.ContentLength > maxBody {
		response.Fail(c, errcode.ErrAssetTooLarge)
		return false
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxBody)
	return true
}

func readAssetUpload(c *gin.Context) (service.UploadInput, error) {
	// 3. 流式读取 multipart，找到 file 字段；不用 ParseMultipartForm，避免先把整个文件缓存一遍
	mr, err := c.Request.MultipartReader()
	if err != nil {
		return service.UploadInput{}, errcode.ErrInvalidParams.WithMsg("请使用 multipart/form-data 上传文件")
	}
	for {
		part, err := mr.NextPart()
		if errors.Is(err, io.EOF) {
			return service.UploadInput{}, errcode.ErrInvalidParams.WithMsg("请选择要上传的文件（字段名 file）")
		}
		if err != nil {
			return service.UploadInput{}, uploadReadErr(err)
		}
		if part.FormName() != assetFormField || part.FileName() == "" {
			continue // 跳过其他字段
		}

		// 4. 交给 service：类型嗅探、大小校验、写存储、入库
		return service.UploadInput{
			FileName: part.FileName(),
			Size:     -1,
			Body:     part,
		}, nil
	}
}

// 获取素材详情（URL 每次现生成，用于刷新过期的签名地址）
func (h *AssetHandler) Get(c *gin.Context) {
	id, ok := pathID(c)
	if !ok {
		return
	}
	view, err := h.svc.View(c.Request.Context(), currentUserID(c), id)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, view)
}

// Download 流式返回当前用户拥有的媒体或平台公开媒体。
func (h *AssetHandler) Download(c *gin.Context) {
	id, ok := pathID(c)
	if !ok {
		return
	}
	file, err := h.svc.Open(c.Request.Context(), currentUserID(c), id)
	if errors.Is(err, provider.ErrAssetNotFound) {
		err = errcode.ErrAssetNotFound
	}
	serveCanvasMedia(c, file, err)
}

// References 返回音频素材在当前用户未删除画布中的引用影响。
func (h *AssetHandler) References(c *gin.Context) {
	id, ok := pathID(c)
	if !ok {
		return
	}
	v, err := h.svc.References(c.Request.Context(), currentUserID(c), id)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, v)
}

// AudioAvailability 返回当前用户自有或官方音色中不可用的素材 ID，不暴露素材归属。
func (h *AssetHandler) AudioAvailability(c *gin.Context) {
	var req model.AssetAudioAvailabilityReq
	if !BindJSON(c, &req) {
		return
	}
	view, err := h.svc.AudioAvailability(c.Request.Context(), currentUserID(c), req.AssetIDs)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, view)
}

// Delete 删除当前用户上传的音频素材；有引用时须提交 references 返回的 confirmation_token。
func (h *AssetHandler) Delete(c *gin.Context) {
	id, ok := pathID(c)
	if !ok {
		return
	}
	if err := h.svc.Delete(c.Request.Context(), currentUserID(c), id, c.Query("confirmation_token")); err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, nil)
}

// ListOfficial 官方参考音色列表：?kind=audio&offset=0&limit=100。
// 官方音色是系统公共素材，所有登录用户可见，供资产页与参考音频选择器列出。
func (h *AssetHandler) ListOfficial(c *gin.Context) {
	offset, limit := 0, 100
	if v := c.Query("offset"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 {
			response.Fail(c, errcode.ErrInvalidParams.WithMsg("offset 不合法"))
			return
		}
		offset = n
	}
	if v := c.Query("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > 100 {
			response.Fail(c, errcode.ErrInvalidParams.WithMsg("limit 必须在 1 到 100 之间"))
			return
		}
		limit = n
	}
	page, err := h.svc.ListOfficial(c.Request.Context(), c.Query("kind"), offset, limit)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, page)
}

// uploadIntentReq 是申请直传的参数。
type uploadIntentReq struct {
	FileName string `json:"file_name" binding:"required,max=255" label:"文件名"`
	Size     int64  `json:"size" binding:"required,min=1" label:"文件大小"`
	MimeType string `json:"mime_type" binding:"required,max=128" label:"文件类型"`
}

// CreateUploadIntent 申请一次上传：存储开启了浏览器直传时返回直传凭证（mode=direct），
// 否则返回 mode=proxy，客户端改走 POST /assets 由后端中转。
func (h *AssetHandler) CreateUploadIntent(c *gin.Context) {
	var req uploadIntentReq
	if !BindJSON(c, &req) {
		return
	}
	view, err := h.svc.CreateUploadIntent(c.Request.Context(), currentUserID(c), service.UploadIntentInput{
		FileName: req.FileName, Size: req.Size, MimeType: req.MimeType,
	})
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, view)
}

// CompleteUpload 登记一次直传：浏览器把文件传到桶里之后调用，后端复核大小与内容类型，返回素材视图。
func (h *AssetHandler) CompleteUpload(c *gin.Context) {
	id, ok := pathID(c)
	if !ok {
		return
	}
	view, err := h.svc.CompleteUpload(c.Request.Context(), currentUserID(c), id)
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, view)
}

// CancelUploadIntent 取消当前账号尚未完成的直传申请。
func (h *AssetHandler) CancelUploadIntent(c *gin.Context) {
	if id, ok := pathID(c); ok {
		respondStorageQuota(c, nil, h.svc.CancelUploadIntent(c.Request.Context(), currentUserID(c), id))
	}
}

// ProxyUploadIntent 通过服务器传输同一个已预留的上传意图。
func (h *AssetHandler) ProxyUploadIntent(c *gin.Context) {
	id, ok := pathID(c)
	if !ok || !limitAssetUpload(c, h.svc.MaxUpload()) {
		return
	}
	file, err := readAssetUpload(c)
	if err != nil {
		response.Fail(c, err)
		return
	}
	view, err := h.svc.ProxyUploadIntent(c.Request.Context(), currentUserID(c), id, file.Body)
	respondStorageQuota(c, view, err)
}

// uploadReadErr 把读取 multipart 的错误翻译成业务错误：超过请求体上限是 413，其余是 400。
func uploadReadErr(err error) error {
	var mbe *http.MaxBytesError
	if errors.As(err, &mbe) {
		return errcode.ErrAssetTooLarge
	}
	return errcode.ErrInvalidParams.WithMsg("上传内容格式错误，请重试")
}
