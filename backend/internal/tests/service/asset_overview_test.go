package service_test

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"video-canvas/internal/config"
	"video-canvas/internal/imageproc"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/provider"
	"video-canvas/internal/repository"
	"video-canvas/internal/service"
)

func TestProcessorOverview(t *testing.T) {
	for _, width := range []int{96, 512} {
		w := newProcWorld(t)
		w.repo.rows[1] = &model.ImageProcessor{ID: 1, StorageID: 2, Status: model.ProcessorPublished, Vendor: imageproc.VendorCloudflare, PublishedConfig: model.JSONText(fmt.Sprintf(`{"domain":"assets.example.com","width":%d,"format":"webp","quality":80,"on_error_redirect":true}`, width))}
		h, _ := procHandles{specs: w.specs}.Get(t.Context(), 2)
		for _, kind := range []string{"thumb", "poster"} {
			for _, overview := range []bool{true, false, true} {
				got, ok, err := w.svc.Resolve(t.Context(), 2, h, "test", kind, overview)
				expected := width
				if overview {
					expected = min(expected, 128)
				}
				if !ok || err != nil || !strings.Contains(got.URL, fmt.Sprintf("width=%d,", expected)) || strings.Contains(got.URL, "onerror=redirect") != (kind == "thumb" && !overview) {
					t.Fatalf("处理规格错误：%s overview=%t 宽度 %d：%+v %v", kind, overview, width, got, err)
				}
			}
		}
	}
}

func TestOverviewVariantNeverUsesOriginal(t *testing.T) {
	for _, kind := range []string{"image", "video"} {
		svc, repo, store := newAssetTestService(config.Storage{})
		a := &model.Asset{ID: 5, UserID: 1, Kind: kind, StorageID: 1, StorageKey: "u1/asset.bin"}
		repo.rows[a.ID] = a
		variant := variantOfKindForTest(kind)
		calls := []string{}
		svc.SetVariantScheduler(fakeVariantScheduler{awaitCalls: &calls})
		if _, err := svc.ResolveVariant(t.Context(), a.StorageKey, variant, true); !errors.Is(err, errcode.ErrAssetNotFound) || len(calls) > 0 || store.urlCalls != 0 {
			t.Fatalf("远景不可等待或签原件：err=%v calls=%v", err, calls)
		}
		if _, err := svc.OpenCanvasVariant(t.Context(), 1, 5, variant, true); !errors.Is(err, errcode.ErrStorageUnavailable) || store.openCalls != 0 {
			t.Fatalf("未就绪预览应可重试，不能读原件：%v", err)
		}
		if _, err := svc.OpenCanvasVariant(t.Context(), 2, 5, variant, true); !errors.Is(err, provider.ErrAssetNotFound) || store.openCalls != 0 {
			t.Fatalf("归属不符应隐藏预览：%v", err)
		}
		svc.SetVariantScheduler(fakeVariantScheduler{ready: map[string]string{"5/" + variant: "standard.jpg", "5/overview": "overview.jpg"}})
		store.objects["overview.jpg"] = []byte{0xff, 0xd8, 0xff, 0xd9}
		store.objects["standard.jpg"] = []byte{0xff, 0xd8, 0xff, 0xe0, 0x00}
		for _, small := range []bool{true, false} {
			file, err := svc.OpenCanvasVariant(t.Context(), 1, 5, variant, small)
			if err != nil {
				t.Fatal(err)
			}
			file.Body.Close()
			if (file.Asset.ByteSize == 4) != small || file.Asset.MimeType != "image/jpeg" || file.URL != "" {
				t.Fatalf("受限预览规格或内容错误：%+v", file.Asset)
			}
		}
	}
}

type overviewRows struct {
	*fakeAssetVariantRepo
	standard *model.AssetVariant
}

func (r *overviewRows) Get(ctx context.Context, id uint64, variant string, out *model.AssetVariant) error {
	if variant == "overview" {
		return r.fakeAssetVariantRepo.Get(ctx, id, variant, out)
	}
	if r.standard == nil || variant != r.standard.Variant {
		return repository.ErrNotFound
	}
	*out = *r.standard
	return nil
}

func TestOverviewDerivedFromReadyJPEG(t *testing.T) {
	for _, kind := range []string{"image", "video"} {
		svc, repo, store := newAssetTestService(config.Storage{})
		a := &model.Asset{ID: 5, UserID: 1, Kind: kind, StorageID: 1, StorageKey: "u1/asset.bin"}
		repo.rows[a.ID] = a
		rows := &overviewRows{fakeAssetVariantRepo: &fakeAssetVariantRepo{}, standard: &model.AssetVariant{ID: 7, AssetID: 5, StorageID: 1, StorageKey: "_variants/v1/standard.jpg", Status: model.AssetVariantReady, Variant: variantOfKindForTest(kind)}}
		store.objects[rows.standard.StorageKey] = []byte("standard-jpeg")
		frames := &fakeFrames{results: []frameResult{{data: []byte("small-jpeg")}}}
		queue := &fakeVariantEnqueuer{}
		worker := service.NewAssetVariantService(rows, repo, newFakeRegistry(1, objectHandle(1, store, time.Hour)), frames)
		worker.SetEnqueuer(queue)
		svc.SetVariantScheduler(worker)
		for range 2 {
			target, err := svc.ResolveVariant(t.Context(), a.StorageKey, rows.standard.Variant, true)
			if err != nil || !strings.Contains(target.RedirectURL, rows.standard.StorageKey) || target.MaxAge > time.Minute {
				t.Fatalf("应短缓存已有预览：%+v %v", target, err)
			}
		}
		if len(queue.ids) != 1 || store.openCalls != 0 || rows.row.Variant != "overview" {
			t.Fatalf("远景只能入队一次，不同步读文件：%v，读取 %d 次", queue.ids, store.openCalls)
		}
		if err := worker.Handle(t.Context(), queue.ids[0]); err != nil {
			t.Fatal(err)
		}
		if len(frames.sources) != 1 || string(frames.sources[0]) != "standard-jpeg" || frames.opts[0].MaxEdge != 128 {
			t.Fatalf("应只从 512 JPEG 派生 128 JPEG：%v", frames.opts)
		}
		target, err := svc.ResolveVariant(t.Context(), a.StorageKey, rows.standard.Variant, true)
		key := service.VariantKey(a.StorageID, a.StorageKey, "overview")
		if err != nil || !strings.Contains(target.RedirectURL, key) || string(store.objects[key]) != "small-jpeg" || len(queue.ids) != 1 {
			t.Fatalf("应复用派生图：%+v %v", target, err)
		}
	}
}

func TestSharedThumbQueuesOldAsset(t *testing.T) {
	svc, repo, store := newAssetTestService(config.Storage{})
	a := &model.Asset{ID: 5, UserID: 1, Kind: "image", StorageID: 1, StorageKey: "u1/photo.jpg"}
	repo.rows[a.ID] = a
	rows, queue := &fakeAssetVariantRepo{}, &fakeVariantEnqueuer{}
	frames := &fakeFrames{results: []frameResult{{data: []byte{0xff, 0xd8, 0xff, 0xd9}}}}
	worker := service.NewAssetVariantService(rows, repo, newFakeRegistry(1, objectHandle(1, store, time.Hour)), frames)
	worker.SetEnqueuer(queue)
	svc.SetVariantScheduler(worker)
	store.objects[a.StorageKey] = []byte("photo")
	for range 2 {
		if _, err := svc.OpenCanvasVariant(t.Context(), 1, 5, "thumb", false); !errors.Is(err, errcode.ErrStorageUnavailable) {
			t.Fatalf("未就绪时不交付原件：%v", err)
		}
	}
	if len(queue.ids) != 1 || rows.row.Variant != "thumb" || store.openCalls != 0 {
		t.Fatalf("历史素材应异步补标准图且不重复入队：%v %d", queue.ids, store.openCalls)
	}
	if err := worker.Handle(t.Context(), queue.ids[0]); err != nil {
		t.Fatal(err)
	}
	file, err := svc.OpenCanvasVariant(t.Context(), 1, 5, "thumb", false)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Body.Close()
	if file.Asset.ByteSize != 4 || frames.opts[0].MaxEdge != 512 || len(queue.ids) != 1 {
		t.Fatal("补图后应复用标准 JPEG")
	}
}

func TestOverviewWorkerRetriesWithoutOpeningVideo(t *testing.T) {
	svc, repo, store := newAssetTestService(config.Storage{})
	a := &model.Asset{ID: 5, UserID: 1, Kind: "video", StorageID: 1, StorageKey: "u1/movie.mp4"}
	repo.rows[a.ID] = a
	rows := &overviewRows{fakeAssetVariantRepo: &fakeAssetVariantRepo{row: &model.AssetVariant{ID: 8, AssetID: 5, Variant: "overview", Status: model.AssetVariantPending, StorageID: 1}}}
	frames := &fakeFrames{results: []frameResult{{data: []byte("small-jpeg")}}}
	worker := service.NewAssetVariantService(rows, repo, newFakeRegistry(1, objectHandle(1, store, time.Hour)), frames)
	svc.SetVariantScheduler(worker)
	if err := worker.Handle(t.Context(), 8); err == nil || store.openCalls != 0 || rows.lastErr != "storage" {
		t.Fatalf("标准图丢失应重试，不能打开原视频：err=%v open=%d", err, store.openCalls)
	}
	rows.standard = &model.AssetVariant{ID: 7, AssetID: 5, StorageID: 1, StorageKey: "poster.jpg", Status: model.AssetVariantReady, Variant: "poster"}
	store.objects["poster.jpg"] = []byte("poster")
	if err := worker.Handle(t.Context(), 8); err != nil || !rows.ready || len(frames.sources) != 1 || string(frames.sources[0]) != "poster" {
		t.Fatalf("重试应只读标准图：err=%v ready=%t", err, rows.ready)
	}
}
