package handler

import (
	"errors"
	"io"
	"net/http"

	"github.com/gin-gonic/gin"

	"video-canvas/internal/middleware"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/response"
	"video-canvas/internal/productplugin"
	"video-canvas/internal/service"
)

// ProductPluginHandler 提供画布插件的管理和读取接口。
type ProductPluginHandler struct{ service *service.ProductPluginService }

// NewProductPluginHandler 创建画布插件管理与读取接口。
func NewProductPluginHandler(svc *service.ProductPluginService) *ProductPluginHandler {
	return &ProductPluginHandler{service: svc}
}

// Preflight 接收 ZIP 并返回待确认的权限与版本。
func (h *ProductPluginHandler) Preflight(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, productplugin.MaxArchive+(64<<10))
	raw, err := readProductPluginUpload(c)
	if err != nil {
		response.Fail(c, err)
		return
	}
	result, err := h.service.Preflight(c.Request.Context(), uint64(middleware.GetUserID(c)), raw)
	replyProductPlugin(c, result, err)
}

func readProductPluginUpload(c *gin.Context) ([]byte, error) {
	reader, err := c.Request.MultipartReader()
	if err != nil {
		return nil, errcode.ErrInvalidParams
	}
	part, err := reader.NextPart()
	if err != nil {
		return nil, productPluginUploadError(err)
	}
	if part.FormName() != "file" || part.FileName() == "" {
		return nil, errcode.ErrInvalidParams
	}
	raw, err := io.ReadAll(io.LimitReader(part, productplugin.MaxArchive+1))
	if err != nil {
		return nil, productPluginUploadError(err)
	}
	if len(raw) > productplugin.MaxArchive {
		return nil, errcode.ErrProductPluginTooLarge
	}
	if _, err = reader.NextPart(); !errors.Is(err, io.EOF) {
		return nil, productPluginUploadError(err)
	}
	return raw, nil
}

func productPluginUploadError(err error) error {
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		return errcode.ErrProductPluginTooLarge
	}
	return errcode.ErrInvalidParams
}

// Install 确认预检中的权限并安装该版本。
func (h *ProductPluginHandler) Install(c *gin.Context) {
	var req service.ProductPluginInstall
	if !BindJSON(c, &req) {
		return
	}
	result, err := h.service.Install(c.Request.Context(), uint64(middleware.GetUserID(c)), req)
	replyProductPlugin(c, result, err)
}

// Operate 启停、回滚或卸载指定插件。
func (h *ProductPluginHandler) Operate(c *gin.Context) {
	var req service.ProductPluginOperation
	if !BindJSON(c, &req) {
		return
	}
	result, err := h.service.Operate(c.Request.Context(), uint64(middleware.GetUserID(c)), c.Param("id"), c.Param("operation"), req)
	replyProductPlugin(c, result, err)
}

// List 返回实例安装状态。
func (h *ProductPluginHandler) List(c *gin.Context) {
	result, err := h.service.List(c.Request.Context())
	replyProductPlugin(c, result, err)
}

// Contributions 返回普通画布可用的动作。
func (h *ProductPluginHandler) Contributions(c *gin.Context) {
	result, err := h.service.Contributions(c.Request.Context(), uint64(middleware.GetUserID(c)))
	replyProductPlugin(c, result, err)
}

// Bundle 返回活动包的结构化数据，脚本字段只供隔离 Worker 使用。
func (h *ProductPluginHandler) Bundle(c *gin.Context) {
	result, err := h.service.Bundle(c.Request.Context(), uint64(middleware.GetUserID(c)), c.Param("id"), c.Param("version"))
	replyProductPlugin(c, result, err)
}

func replyProductPlugin(c *gin.Context, data any, err error) {
	c.Header("Cache-Control", "no-store")
	c.Header("X-Content-Type-Options", "nosniff")
	if err != nil {
		response.Fail(c, err)
		return
	}
	response.OK(c, data)
}

// Apps 返回已上架工具及当前账号的安装状态。
func (h *ProductPluginHandler) Apps(c *gin.Context) {
	result, err := h.service.Apps(c.Request.Context(), uint64(middleware.GetUserID(c)), "")
	replyProductPlugin(c, result, err)
}

// SelectApp 设置当前账号对指定版本的选择。
func (h *ProductPluginHandler) SelectApp(c *gin.Context) {
	var req service.AppChoice
	if !BindJSON(c, &req) {
		return
	}
	err := h.service.SelectApp(c.Request.Context(), uint64(middleware.GetUserID(c)), c.Param("id"), req)
	replyProductPlugin(c, gin.H{"added": req.Added}, err)
}

// AppVersions 只返回版本号、摘要和当前活动标记。
func (h *ProductPluginHandler) AppVersions(c *gin.Context) {
	result, err := h.service.AppVersions(c.Request.Context(), uint64(middleware.GetUserID(c)), c.Param("id"))
	replyProductPlugin(c, result, err)
}
