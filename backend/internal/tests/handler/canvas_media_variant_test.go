package handler_test

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"video-canvas/internal/handler"
	"video-canvas/internal/middleware"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/provider"
	"video-canvas/internal/repository"
	"video-canvas/internal/service"
)

type mediaGrant struct {
	service.CanvasShareRepo
	active bool
	media  string
}

func (g *mediaGrant) SharedCanvas(_ context.Context, user, id uint64) (*model.CanvasProject, error) {
	if !g.active || user != 8 || id != 13 {
		return nil, repository.ErrNotFound
	}
	return &model.CanvasProject{ID: id, UserID: 9, PayloadJSON: []byte(`{"nodes":[{"id":"n","type":"canvas","data":{"kind":"image","assetId":"` + g.media + `","src":"/files/private"}}],"edges":[]}`)}, nil
}

type scopedPreviews struct {
	service.CanvasShareAssets
	reads int
}

func (s *scopedPreviews) Open(_ context.Context, _, _ uint64) (*provider.AssetFile, error) {
	return nil, provider.ErrAssetNotFound
}

func (s *scopedPreviews) OpenCanvasVariant(_ context.Context, owner, id uint64, kind string, overview bool) (*provider.AssetFile, error) {
	s.reads++
	if kind == "poster" {
		return nil, errcode.ErrStorageUnavailable
	}
	if owner != 9 || id != 21 || kind != "thumb" || !overview {
		return nil, provider.ErrAssetNotFound
	}
	return &provider.AssetFile{Asset: &model.Asset{MimeType: "image/jpeg", ByteSize: 5}, Body: io.NopCloser(strings.NewReader("small"))}, nil
}

func TestCanvasMediaVariant(t *testing.T) {
	grant, assets := &mediaGrant{active: true, media: "21"}, &scopedPreviews{}
	svc := service.NewCanvasShareService(grant, assets, nil)
	h := handler.NewCanvasShareHandler(svc)
	engine := gin.New()
	engine.Use(func(c *gin.Context) { c.Set(middleware.CtxUserIDKey, uint(8)); c.Next() })
	engine.Match([]string{"GET", "HEAD"}, "/api/v1/canvas-media/:id/:asset", h.Media)
	path := "/api/v1/canvas-media/" + idcodec.Encode(13) + "/" + idcodec.Encode(21) + "?variants=1"
	get := func(method, url string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		engine.ServeHTTP(w, httptest.NewRequest(method, url, nil))
		return w
	}
	view, err := svc.Read(t.Context(), 8, 13)
	if err != nil || !strings.Contains(string(view.PayloadJSON), path) || strings.Contains(string(view.PayloadJSON), "/files/private") {
		t.Errorf("协作地址应带能力标志且隐藏真实地址，err=%v", err)
	}
	url := path + "&v=thumb&size=overview"
	for _, method := range []string{"GET", "HEAD"} {
		w := get(method, url)
		if w.Code != 200 || w.Header().Get("Location") != "" || w.Header().Get("Cache-Control") != "private, no-store" || w.Header().Get("Content-Type") != "image/jpeg" || w.Header().Get("Content-Length") != "5" {
			t.Errorf("%s 未返回受限缩略图：%d %v", method, w.Code, w.Header())
		}
		if method == "GET" && w.Body.String() != "small" || method == "HEAD" && w.Body.Len() != 0 {
			t.Errorf("响应内容与方法不符：%s", method)
		}
	}
	if w := get("GET", path+"&v=unknown"); w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "10001") {
		t.Errorf("未知规格不应读取原件：%d", w.Code)
	}
	grant.media = "22"
	if w := get("GET", url); w.Code != 404 || assets.reads != 2 {
		t.Errorf("已移除素材仍可访问：%d，读取次数 %d", w.Code, assets.reads)
	}
	grant.media, grant.active = "21", false
	if w := get("GET", url); w.Code != 404 || assets.reads != 2 {
		t.Errorf("撤销权限后仍可访问：%d，读取次数 %d", w.Code, assets.reads)
	}
}

func TestSharedPosterPending(t *testing.T) {
	grant, assets := &mediaGrant{active: true, media: "21"}, &scopedPreviews{}
	h := handler.NewCanvasShareHandler(service.NewCanvasShareService(grant, assets, nil))
	engine := gin.New()
	engine.Use(func(c *gin.Context) { c.Set(middleware.CtxUserIDKey, uint(8)); c.Next() })
	engine.GET("/api/v1/canvas-media/:id/:asset", h.Media)
	path := "/api/v1/canvas-media/" + idcodec.Encode(13) + "/" + idcodec.Encode(21)
	for _, tc := range []struct {
		query  string
		active bool
		status int
	}{
		{"?v=poster", true, http.StatusNotFound},
		{"?variants=1&v=poster", true, http.StatusBadGateway},
		{"?variants=1&v=poster", false, http.StatusNotFound},
	} {
		grant.active = tc.active
		w := httptest.NewRecorder()
		engine.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path+tc.query, nil))
		if w.Code != tc.status || w.Header().Get("Cache-Control") != "private, no-store" {
			t.Errorf("query=%s active=%v code=%d cache=%q", tc.query, tc.active, w.Code, w.Header().Get("Cache-Control"))
		}
	}
	if assets.reads != 2 {
		t.Fatalf("撤权之后不应读取封面，实际共读 %d 次", assets.reads)
	}
}
