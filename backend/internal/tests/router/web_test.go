package router_test

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"video-canvas/internal/handler"
	"video-canvas/internal/router"
)

// 生产镜像由 Go 提供前端。页面刷新和缺失的静态文件必须与接口错误区分。
func TestWebRoutes(t *testing.T) {
	r := router.New("test", proxyJWTSecret, router.Handlers{
		Health: &handler.HealthHandler{}, CLIInstall: handler.NewCLIInstallHandler(),
		Web: fstest.MapFS{
			"index.html":     {Data: []byte("<html>canvas</html>")},
			"assets/main.js": {Data: []byte("export default 42")},
			"favicon.svg":    {Data: []byte("<svg/>")},
		},
	})
	for _, target := range []string{"/", "/index.html", "/assets", "/assets/", "/canvas/abc/reader?token=x", "/admin/ai/models"} {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, target, nil))
		if w.Code != 200 || w.Body.String() != "<html>canvas</html>" || w.Header().Get("Cache-Control") != "no-cache" {
			t.Errorf("%s 页面应允许刷新并重新验证：%d %s %v", target, w.Code, w.Body, w.Header())
		}
	}
	for _, tc := range []struct {
		method, path  string
		code          int
		content, body string
	}{
		{"GET", "/assets/main.js", 200, "javascript", "export default 42"},
		{"HEAD", "/assets/main.js", 200, "javascript", ""},
		{"GET", "/favicon.svg", 200, "image/svg+xml", "<svg/>"},
		{"GET", "/api/v1/cli/install.sh", 200, "text/plain", ""},
		{"GET", "/assets/stale.js", 404, "application/json", "10002"},
		{"GET", "/api/v1/missing", 404, "application/json", "10002"},
		{"GET", "/api", 404, "application/json", "10002"},
		{"GET", "/files/private", 404, "application/json", "10002"},
		{"GET", "/internal/platform/v1/missing", 404, "application/json", "10002"},
		{"GET", "/%2e%2e/index.html", 404, "application/json", "10002"},
		{"POST", "/canvas/abc", 404, "application/json", "10002"},
	} {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(tc.method, tc.path, nil))
		if w.Code != tc.code || !strings.Contains(w.Header().Get("Content-Type"), tc.content) ||
			!strings.Contains(w.Body.String(), tc.body) || (tc.method == "HEAD" && w.Body.Len() != 0) {
			t.Errorf("%s %s: %d %v %s", tc.method, tc.path, w.Code, w.Header(), w.Body)
		}
	}
}

// 本地开发由 Vite 提供页面，未打包前端时保留原有的 API 404。
func TestWebDisabled(t *testing.T) {
	r := router.New("test", proxyJWTSecret, router.Handlers{Health: &handler.HealthHandler{}})
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/", nil))
	if w.Code != 404 || !strings.Contains(w.Body.String(), "10002") {
		t.Fatalf("未配置前端时的响应 %d %s", w.Code, w.Body)
	}
}

// 生产入口替代 Nginx 后仍须限制请求大小，不能把超大请求交给业务层。
func TestWebUploadLimit(t *testing.T) {
	r := router.New("test", proxyJWTSecret, router.Handlers{
		Health: &handler.HealthHandler{}, CLIInstall: handler.NewCLIInstallHandler(),
		Web: fstest.MapFS{},
	})
	for _, tc := range []struct {
		size int64
		want int
	}{
		{110 << 20, http.StatusOK},
		{110<<20 + 1, http.StatusRequestEntityTooLarge},
	} {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/cli/install.sh", strings.NewReader("x"))
		req.ContentLength = tc.size
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != tc.want {
			t.Errorf("请求大小 %d，应为 %d，实际 %d", tc.size, tc.want, w.Code)
		}
	}
}
