package router

import (
	"io"
	"io/fs"
	"net/http"
	"path"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/response"
)

// webFallback 只接管未匹配的页面和静态资源，API、素材和内部路径保留 JSON 404。
func webFallback(files fs.FS) gin.HandlerFunc {
	return func(c *gin.Context) {
		method := c.Request.Method
		if files != nil && (method == http.MethodGet || method == http.MethodHead) {
			if name := webFile(c.Request.URL.Path); name != "" && serveWebFile(c, files, name) {
				return
			}
		}
		response.Fail(c, errcode.ErrNotFound)
	}
}

// webFile 将无扩展名的前端路由（包括与 Vite 目录同名的 /assets）交给 SPA。
// 请求失效的脚本或样式时不返回 HTML，避免浏览器把登录页当成模块加载。
func webFile(raw string) string {
	name := strings.TrimSuffix(strings.TrimPrefix(raw, "/"), "/")
	prefix, _, _ := strings.Cut(name, "/")
	switch prefix {
	case "api", "files", "internal", "health":
		return ""
	}
	if name != "" && (!fs.ValidPath(name) || strings.Contains(name, "\\")) {
		return ""
	}
	if path.Ext(name) == "" {
		return "index.html"
	}
	return name
}

// serveWebFile 直接从只读文件系统流式响应，支持 HEAD 和 Range，不提供目录列表。
func serveWebFile(c *gin.Context, files fs.FS, name string) bool {
	f, err := files.Open(name)
	if err != nil {
		return false
	}
	defer f.Close()
	content, ok := f.(io.ReadSeeker)
	if !ok {
		return false
	}
	if name == "index.html" {
		c.Header("Cache-Control", "no-cache")
	} else if strings.HasPrefix(name, "assets/") {
		c.Header("Cache-Control", "public, max-age=31536000, immutable")
	}
	http.ServeContent(c.Writer, c.Request, name, time.Time{}, content)
	return true
}

// limitWebBody 保留旧 Web 入口的 110 MiB 上限，分块上传也按流式读取限制。
// 各业务接口继续执行更严格的校验。
func limitWebBody(c *gin.Context) {
	const maxBytes = 110 << 20
	if c.Request.ContentLength > maxBytes {
		c.AbortWithStatus(http.StatusRequestEntityTooLarge)
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxBytes)
	c.Next()
}
