package service_test

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"video-canvas/internal/config"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/provider"
	"video-canvas/internal/service"
)

func TestAssetServiceOpenCanvasPoster(t *testing.T) {
	cover := []byte{0xff, 0xd8, 0xff, 0xd9}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		switch req.URL.Path {
		case "/poster":
			_, _ = w.Write(cover)
		case "/redirect":
			http.Redirect(w, req, "/poster", http.StatusFound)
		case "/oversized":
			w.Header().Set("Content-Length", "9000000")
			w.WriteHeader(http.StatusOK)
		default:
			_, _ = w.Write([]byte("not an image"))
		}
	}))
	defer server.Close()
	for _, tc := range []struct {
		name, path, kind string
		user             uint64
		calls            int
	}{
		{"正确封面", "/poster", "video", 1, 1},
		{"无处理服务", "", "video", 1, 1},
		{"拒绝非图片", "/invalid", "video", 1, 1},
		{"拒绝跳转", "/redirect", "video", 1, 1},
		{"限制封面大小", "/oversized", "video", 1, 1},
		{"拒绝非视频", "/poster", "image", 1, 0},
		{"拒绝无归属", "/poster", "video", 2, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			svc, repo, _ := newAssetTestService(config.Storage{})
			repo.rows[5] = &model.Asset{ID: 5, UserID: 1, Kind: tc.kind, StorageID: 1, StorageKey: "u1/video.mp4"}
			resolver := &fakeVariantResolver{targets: map[string]service.VariantTarget{}}
			if tc.path != "" {
				resolver.targets["poster"] = service.VariantTarget{URL: server.URL + tc.path, Signed: true}
			}
			svc.SetVariantResolver(resolver)
			file, err := svc.OpenCanvasVariant(context.Background(), tc.user, 5, "poster", false)
			if file != nil {
				defer file.Body.Close()
			}
			if resolver.calls != tc.calls {
				t.Fatalf("处理服务调用次数: %d，不是 %d", resolver.calls, tc.calls)
			}
			if tc.name != "正确封面" {
				if !errors.Is(err, provider.ErrAssetNotFound) {
					t.Fatalf("应回退占位: %v", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			body, err := io.ReadAll(file.Body)
			if err != nil || !bytes.Equal(body, cover) || file.Asset.MimeType != "image/jpeg" || file.URL != "" {
				t.Fatalf("封面不符: %v, %v", file.Asset.MimeType, err)
			}
		})
	}
}

func TestAssetServiceOpenCanvasPoster_LocalVariant(t *testing.T) {
	jpegBytes := []byte{0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 'J', 'F', 'I', 'F', 0x00, 0xff, 0xd9}
	const derived = "_variants/v1/abc.jpg"
	newSvc := func(user uint64, ready map[string]string, body []byte) (*service.AssetService, *fakeAssetStore) {
		svc, repo, store := newAssetTestService(config.Storage{})
		repo.rows[5] = &model.Asset{ID: 5, UserID: user, Kind: "video", StorageID: 1, StorageKey: "u1/video.mp4"}
		store.objects[derived] = body
		svc.SetVariantResolver(&fakeVariantResolver{targets: map[string]service.VariantTarget{}})
		svc.SetVariantScheduler(fakeVariantScheduler{ready: ready})
		return svc, store
	}

	t.Run("没有处理服务：读取预生成的首帧", func(t *testing.T) {
		svc, _ := newSvc(1, map[string]string{"5/poster": derived}, jpegBytes)
		file, err := svc.OpenCanvasVariant(context.Background(), 1, 5, "poster", false)
		if err != nil {
			t.Fatal(err)
		}
		defer file.Body.Close()
		body, _ := io.ReadAll(file.Body)
		if !bytes.Equal(body, jpegBytes) || file.Asset.MimeType != "image/jpeg" || file.Asset.ByteSize != int64(len(jpegBytes)) {
			t.Fatalf("封面不符：%q %+v", body, file.Asset)
		}
	})

	t.Run("预生成尚未就绪时允许稍后重试", func(t *testing.T) {
		svc, store := newSvc(1, nil, jpegBytes)
		if _, err := svc.OpenCanvasVariant(context.Background(), 1, 5, "poster", false); !errors.Is(err, errcode.ErrStorageUnavailable) {
			t.Fatalf("有权查看但封面未就绪时应允许重试：%v", err)
		}
		if store.openCalls != 0 {
			t.Errorf("没有 ready 记录时不应读存储：%d", store.openCalls)
		}
	})

	t.Run("不是素材归属人：不暴露派生对象", func(t *testing.T) {
		svc, store := newSvc(1, map[string]string{"5/poster": derived}, jpegBytes)
		if _, err := svc.OpenCanvasVariant(context.Background(), 2, 5, "poster", false); !errors.Is(err, provider.ErrAssetNotFound) || store.openCalls != 0 {
			t.Fatalf("err=%v open=%d", err, store.openCalls)
		}
	})

	t.Run("派生对象不是图片或已丢失：回退占位", func(t *testing.T) {
		svc, _ := newSvc(1, map[string]string{"5/poster": derived}, []byte("not an image"))
		if _, err := svc.OpenCanvasVariant(context.Background(), 1, 5, "poster", false); !errors.Is(err, provider.ErrAssetNotFound) {
			t.Fatalf("非图片应回退占位：%v", err)
		}
		svc2, _ := newSvc(1, map[string]string{"5/poster": "_variants/v1/missing.jpg"}, jpegBytes)
		if _, err := svc2.OpenCanvasVariant(context.Background(), 1, 5, "poster", false); !errors.Is(err, provider.ErrAssetNotFound) {
			t.Fatalf("对象丢失应回退占位：%v", err)
		}
	})
}
