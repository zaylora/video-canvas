package handler

import (
	"github.com/gin-gonic/gin"

	"video-canvas/internal/middleware"
	"video-canvas/internal/service"
)

// PluginMarketHandler 处理实例管理员的商城请求。
type PluginMarketHandler struct{ Market *service.PluginMarket }

// Catalog 读取商城公开的已发布版本。
func (h *PluginMarketHandler) Catalog(c *gin.Context) {
	result, err := h.Market.Catalog(c.Request.Context())
	replyProductPlugin(c, result, err)
}

// Prepare 下载并预检选中的商城版本。
func (h *PluginMarketHandler) Prepare(c *gin.Context) {
	var req service.MarketRelease
	if !BindJSON(c, &req) {
		return
	}
	result, err := h.Market.Prepare(c.Request.Context(), uint64(middleware.GetUserID(c)), req)
	replyProductPlugin(c, result, err)
}

// Prompt 读取或记录当前管理员的首次连接提示。
func (h *PluginMarketHandler) Prompt(seen bool) gin.HandlerFunc {
	return func(c *gin.Context) {
		show, err := h.Market.Prompt(c.Request.Context(), uint64(middleware.GetUserID(c)), seen)
		replyProductPlugin(c, gin.H{"show": show}, err)
	}
}

// Connection 查询绑定状态或签发短期授权链接。
func (h *PluginMarketHandler) Connection(start bool) gin.HandlerFunc {
	return func(c *gin.Context) {
		result, err := h.Market.Connection(c.Request.Context(), start)
		replyProductPlugin(c, result, err)
	}
}
