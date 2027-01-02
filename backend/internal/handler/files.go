package handler

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/logger"
	"video-canvas/internal/service"
	"video-canvas/internal/storage"
)

// FileResolver 决定一个对象 key 怎么提供给浏览器，由 service.AssetService 实现。
type FileResolver interface {
	ResolveFile(ctx context.Context, key string) (*service.FileTarget, error)
	// ResolveVariant 解析缩略图和封面，只有普通规格的图片允许自动回退原图。
	ResolveVariant(ctx context.Context, key, variant string, overview bool) (*service.FileTarget, error)
}

// NewFilesHandler 返回 /files/*filepath 的处理器（GET 与 HEAD 都挂它）。
//
// 画布 payload 里存的素材地址永远是这个稳定路径：本地存储直接由后端提供文件（支持 Range，视频可拖动），
// 对象存储在访问的这一刻现签名并 302 跳转，所以地址永不过期、换存储也不变。
// 不鉴权：<video> / <img> 要直接引用，靠 key 不可猜测保护，和原来的本地存储一致。
func NewFilesHandler(res FileResolver) gin.HandlerFunc {
	return func(c *gin.Context) {
		key := strings.TrimPrefix(c.Param("filepath"), "/")
		if strings.HasPrefix(key, model.CanvasArchiveObjectPrefix) {
			c.AbortWithStatus(http.StatusNotFound)
			return
		}
		// 带 v 参数是请求缩略图 / 封面：不带就是原文件，行为和以前完全一致
		var (
			target *service.FileTarget
			err    error
		)
		if variant := c.Query("v"); variant != "" {
			target, err = res.ResolveVariant(c.Request.Context(), key, variant, c.Query("size") == "overview")
		} else {
			target, err = res.ResolveFile(c.Request.Context(), key)
		}
		if err != nil {
			if c.Query("size") == "overview" {
				c.Header("Cache-Control", "no-store")
			}
			var e *errcode.Error
			if errors.As(err, &e) {
				c.AbortWithStatus(e.HTTPStatus())
				return
			}
			logger.Error("解析素材文件失败", zap.String("key", key), zap.Error(err))
			c.AbortWithStatus(http.StatusInternalServerError)
			return
		}

		if target.Local != nil {
			key := target.LocalKey
			if key == "" {
				key = strings.TrimPrefix(c.Param("filepath"), "/")
			}
			// 本地临时替代图不能按不可变对象长期缓存，等远景图就绪后要能升级。
			if target.MaxAge > 0 {
				c.Header("Cache-Control", "private, max-age="+strconv.Itoa(int(target.MaxAge.Seconds())))
			}
			storage.ServeFile(target.Local, key)(c)
			return
		}

		// 跳转本身可以缓存一段时间（不超过签名有效期的 1/4，保证浏览器拿到的地址一定还没过期）；
		// no-referrer 避免把站点页面地址带给存储服务商
		h := c.Writer.Header()
		h.Set("Cache-Control", "private, max-age="+strconv.Itoa(int(target.MaxAge.Seconds())))
		h.Set("Referrer-Policy", "no-referrer")
		c.Redirect(http.StatusFound, target.RedirectURL)
	}
}
