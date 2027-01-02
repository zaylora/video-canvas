package service_test

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	. "video-canvas/internal/service"

	"video-canvas/internal/config"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/repository"
	"video-canvas/internal/storage"
)

// fakeVariantResolver 实现 AssetVariantResolver：按 变体 返回预置结果，并记录收到的参数。
type fakeVariantResolver struct {
	targets  map[string]VariantTarget // key: 变体
	err      error
	gotStore uint64
	gotKey   string
	calls    int
}

// fakeVariantScheduler 实现 AssetVariantScheduler：ready 里登记的“素材 id/变体”视为已预生成。
type fakeVariantScheduler struct {
	ready map[string]string
	// awaited 登记“等一会儿就会就绪”的变体；awaitCalls 记录 AwaitKey 被调用的变体
	awaited    map[string]string
	awaitCalls *[]string
}

func (fakeVariantScheduler) Schedule(context.Context, *model.Asset) error { return nil }

func (f fakeVariantScheduler) AwaitKey(_ context.Context, assetID uint64, variant string) (string, bool) {
	if f.awaitCalls != nil {
		*f.awaitCalls = append(*f.awaitCalls, variant)
	}
	key, ok := f.awaited[fmt.Sprintf("%d/%s", assetID, variant)]
	return key, ok
}

func (f fakeVariantScheduler) ReadyKey(_ context.Context, assetID uint64, variant string) (string, bool) {
	key, ok := f.ready[fmt.Sprintf("%d/%s", assetID, variant)]
	return key, ok
}

func (f fakeVariantScheduler) PreviewKey(ctx context.Context, a *model.Asset, overview bool) (string, bool) {
	if !overview {
		return f.ReadyKey(ctx, a.ID, variantOfKindForTest(a.Kind))
	}
	if key, ok := f.ReadyKey(ctx, a.ID, "overview"); ok {
		return key, true
	}
	key, _ := f.ReadyKey(ctx, a.ID, variantOfKindForTest(a.Kind))
	return key, false
}

type fakeAssetVariantRepo struct {
	row            *model.AssetVariant
	nextID         uint64
	ready          bool
	readyAfterGets int // 大于 0：第 N 次 Get 时记录转为 ready，模拟 worker 在等待期间完成
	gets           int
	readyKey       string
	failCount      int
	lastErr        string
}

func (f *fakeAssetVariantRepo) CreatePending(_ context.Context, v *model.AssetVariant, enqueue repository.AssetVariantEnqueuer) error {
	if f.row == nil {
		f.nextID++
		v.ID = f.nextID
		cp := *v
		f.row = &cp
	} else {
		*v = *f.row
	}
	if v.Status == model.AssetVariantPending || v.Status == model.AssetVariantFailed {
		return enqueue.EnqueueAssetVariantTx(context.Background(), nil, v.ID)
	}
	return nil
}
func (f *fakeAssetVariantRepo) Get(_ context.Context, _ uint64, _ string, out *model.AssetVariant) error {
	if f.row == nil {
		return repository.ErrNotFound
	}
	f.gets++
	if f.readyAfterGets > 0 && f.gets >= f.readyAfterGets {
		f.row.Status, f.row.StorageKey = model.AssetVariantReady, "_variants/v1/late.jpg"
	}
	*out = *f.row
	return nil
}
func (f *fakeAssetVariantRepo) GetByID(context.Context, uint64) (*model.AssetVariant, error) {
	return f.row, nil
}
func (f *fakeAssetVariantRepo) MarkRunning(context.Context, uint64) (*model.AssetVariant, error) {
	if f.row.Status == model.AssetVariantPending || f.row.Status == model.AssetVariantFailed {
		f.row.Status = model.AssetVariantRunning
	}
	return f.row, nil
}
func (f *fakeAssetVariantRepo) MarkReady(_ context.Context, _ uint64, _ uint64, key string) error {
	f.ready, f.readyKey = true, key
	f.row.Status, f.row.StorageKey = model.AssetVariantReady, key
	return nil
}
func (f *fakeAssetVariantRepo) MarkFailed(_ context.Context, _ uint64, message string, _ time.Time) error {
	f.failCount++
	f.lastErr = message
	f.row.Status = model.AssetVariantFailed
	return nil
}
func (f *fakeAssetVariantRepo) DeleteByAsset(context.Context, uint64) error { return nil }

type fakeVariantEnqueuer struct{ ids []uint64 }

func (f *fakeVariantEnqueuer) EnqueueAssetVariantTx(_ context.Context, _ *sql.Tx, id uint64) error {
	f.ids = append(f.ids, id)
	return nil
}

func (f *fakeVariantResolver) Resolve(_ context.Context, storageID uint64, _ *storage.Handle, key, variant string, _ bool) (VariantTarget, bool, error) {
	f.calls++
	f.gotStore, f.gotKey = storageID, key
	if f.err != nil {
		return VariantTarget{}, false, f.err
	}
	t, ok := f.targets[variant]
	return t, ok, nil
}

func TestAssetService_ResolveVariant(t *testing.T) {
	ctx := context.Background()
	seed := func(repo *fakeAssetRepo, kind string) {
		repo.rows[5] = &model.Asset{ID: 5, UserID: 1, Kind: kind, StorageID: 2, StorageKey: "u1/202610/a.bin", MimeType: kind + "/x"}
	}
	newSvc := func(kind string, res AssetVariantResolver) (*AssetService, *fakeAssetStore) {
		repo := newFakeAssetRepo()
		seed(repo, kind)
		store := newFakeAssetStore()
		svc := NewAssetService(repo, newFakeRegistry(2, objectHandle(2, store, 2*time.Hour)), config.Storage{})
		if res != nil {
			svc.SetVariantResolver(res)
		}
		return svc, store
	}
	const key = "u1/202610/a.bin"

	t.Run("有处理服务：302 到处理地址；公开读缓存一天，并把存储与 key 交给解析器", func(t *testing.T) {
		res := &fakeVariantResolver{targets: map[string]VariantTarget{"thumb": {URL: "https://assets.example.com/cdn-cgi/image/width=512/x"}}}
		svc, store := newSvc("image", res)
		tgt, err := svc.ResolveVariant(ctx, key, "thumb", false)
		if err != nil || tgt.RedirectURL != "https://assets.example.com/cdn-cgi/image/width=512/x" || tgt.Local != nil {
			t.Fatalf("实际 %+v err=%v", tgt, err)
		}
		if tgt.MaxAge != 24*time.Hour {
			t.Errorf("公开读地址永久稳定，应缓存 24h，实际 %v", tgt.MaxAge)
		}
		if res.gotStore != 2 || res.gotKey != key {
			t.Errorf("应把素材所在存储和 key 交给解析器：%d %q", res.gotStore, res.gotKey)
		}
		if store.urlCalls != 0 {
			t.Error("命中处理服务时不应再给原图签名")
		}
	})

	t.Run("带签名的处理地址：缓存不超过签名有效期的 1/4", func(t *testing.T) {
		res := &fakeVariantResolver{targets: map[string]VariantTarget{"thumb": {URL: "https://x/y?sig=1", Signed: true}}}
		svc, _ := newSvc("image", res)
		tgt, err := svc.ResolveVariant(ctx, key, "thumb", false)
		if err != nil || tgt.MaxAge != 30*time.Minute {
			t.Fatalf("ttl 2h 的 1/4 应为 30m：%+v err=%v", tgt, err)
		}
	})

	t.Run("视频封面", func(t *testing.T) {
		res := &fakeVariantResolver{targets: map[string]VariantTarget{"poster": {URL: "https://assets.example.com/cdn-cgi/media/x"}}}
		svc, _ := newSvc("video", res)
		tgt, err := svc.ResolveVariant(ctx, key, "poster", false)
		if err != nil || tgt.RedirectURL != "https://assets.example.com/cdn-cgi/media/x" {
			t.Fatalf("实际 %+v err=%v", tgt, err)
		}
	})

	t.Run("缩略图没有处理服务：回退原图，缓存压到 60 秒以内", func(t *testing.T) {
		svc, store := newSvc("image", &fakeVariantResolver{targets: map[string]VariantTarget{}})
		tgt, err := svc.ResolveVariant(ctx, key, "thumb", false)
		if err != nil || tgt.RedirectURL != "https://cdn.test/u1/202610/a.bin?ttl=2h0m0s" || store.urlCalls != 1 {
			t.Fatalf("应回退到原图的签名地址：%+v err=%v", tgt, err)
		}
		if tgt.MaxAge != 60*time.Second {
			t.Errorf("回退地址缓存应不超过 60s，以便处理服务发布后尽快生效，实际 %v", tgt.MaxAge)
		}
	})

	t.Run("缩略图回退到本地存储：直接提供文件", func(t *testing.T) {
		local, err := storage.NewLocal(config.LocalStorage{Dir: t.TempDir()})
		if err != nil {
			t.Fatal(err)
		}
		repo := newFakeAssetRepo()
		repo.rows[5] = &model.Asset{ID: 5, UserID: 1, Kind: "image", StorageID: 1, StorageKey: key, MimeType: "image/png"}
		svc := NewAssetService(repo, newFakeRegistry(1, &storage.Handle{ID: 1, Provider: storage.ProviderLocal, Storage: local}), config.Storage{})
		tgt, err := svc.ResolveVariant(ctx, key, "thumb", false)
		if err != nil || tgt.Local != local {
			t.Fatalf("实际 %+v err=%v", tgt, err)
		}
	})

	t.Run("没有配置解析器：和没有处理服务一样回退", func(t *testing.T) {
		svc, _ := newSvc("image", nil)
		if tgt, err := svc.ResolveVariant(ctx, key, "thumb", false); err != nil || tgt.RedirectURL == "" {
			t.Fatalf("实际 %+v err=%v", tgt, err)
		}
	})

	t.Run("预生成已完成：按变体记录直接指向派生对象，不探测存储", func(t *testing.T) {
		svc, store := newSvc("image", &fakeVariantResolver{targets: map[string]VariantTarget{}})
		const derived = "_variants/v1/abc.jpg"
		svc.SetVariantScheduler(fakeVariantScheduler{ready: map[string]string{"5/thumb": derived}})
		tgt, err := svc.ResolveVariant(ctx, key, "thumb", false)
		if err != nil || !strings.Contains(tgt.RedirectURL, derived) {
			t.Fatalf("应返回派生对象地址：%+v err=%v", tgt, err)
		}
		if store.openCalls != 0 || store.urlCalls != 1 {
			t.Fatalf("不应 Open 存储、只给派生对象签一次名：open=%d url=%d", store.openCalls, store.urlCalls)
		}
	})

	t.Run("预生成未完成：图片回原图，视频 404", func(t *testing.T) {
		svc, store := newSvc("image", &fakeVariantResolver{targets: map[string]VariantTarget{}})
		svc.SetVariantScheduler(fakeVariantScheduler{})
		tgt, err := svc.ResolveVariant(ctx, key, "thumb", false)
		if err != nil || !strings.Contains(tgt.RedirectURL, key) || store.openCalls != 0 {
			t.Fatalf("图片应回原图：%+v err=%v open=%d", tgt, err, store.openCalls)
		}
		vsvc, _ := newSvc("video", &fakeVariantResolver{targets: map[string]VariantTarget{}})
		vsvc.SetVariantScheduler(fakeVariantScheduler{})
		if _, err := vsvc.ResolveVariant(ctx, key, "poster", false); !errors.Is(err, errcode.ErrAssetNotFound) {
			t.Fatalf("视频应 404：%v", err)
		}
	})

	t.Run("封面还在生成：等它就绪后直接指向派生对象；缩略图不等，直接回原图", func(t *testing.T) {
		var calls []string
		sched := fakeVariantScheduler{awaited: map[string]string{"5/poster": "_variants/v1/p.jpg"}, awaitCalls: &calls}
		vsvc, _ := newSvc("video", &fakeVariantResolver{targets: map[string]VariantTarget{}})
		vsvc.SetVariantScheduler(sched)
		tgt, err := vsvc.ResolveVariant(ctx, key, "poster", false)
		if err != nil || !strings.Contains(tgt.RedirectURL, "_variants/v1/p.jpg") {
			t.Fatalf("应等到封面就绪：%+v err=%v", tgt, err)
		}
		isvc, _ := newSvc("image", &fakeVariantResolver{targets: map[string]VariantTarget{}})
		isvc.SetVariantScheduler(sched)
		if _, err := isvc.ResolveVariant(ctx, key, "thumb", false); err != nil {
			t.Fatal(err)
		}
		if len(calls) != 1 || calls[0] != "poster" {
			t.Fatalf("只有封面才等待：%v", calls)
		}
	})

	t.Run("有处理服务时不等待", func(t *testing.T) {
		var calls []string
		res := &fakeVariantResolver{targets: map[string]VariantTarget{"poster": {URL: "https://cdn/p"}}}
		vsvc, _ := newSvc("video", res)
		vsvc.SetVariantScheduler(fakeVariantScheduler{awaitCalls: &calls})
		if tgt, err := vsvc.ResolveVariant(ctx, key, "poster", false); err != nil || tgt.RedirectURL != "https://cdn/p" || len(calls) != 0 {
			t.Fatalf("tgt=%+v err=%v calls=%v", tgt, err, calls)
		}
	})

	t.Run("封面没有处理服务：404，不回退到几十 MB 的原视频", func(t *testing.T) {
		svc, _ := newSvc("video", &fakeVariantResolver{targets: map[string]VariantTarget{}})
		_, err := svc.ResolveVariant(ctx, key, "poster", false)
		if got := assetErrCode(t, err); got != errcode.ErrAssetNotFound.Code {
			t.Fatalf("实际 %d", got)
		}
	})

	t.Run("解析器报错：缩略图回退原图，封面 404，都不暴露内部原因", func(t *testing.T) {
		res := &fakeVariantResolver{err: errors.New("sign failed: secret xyz")}
		svc, _ := newSvc("image", res)
		if tgt, err := svc.ResolveVariant(ctx, key, "thumb", false); err != nil || tgt.RedirectURL == "" {
			t.Fatalf("缩略图应回退：%+v err=%v", tgt, err)
		}
		svc2, _ := newSvc("video", res)
		_, err := svc2.ResolveVariant(ctx, key, "poster", false)
		if got := assetErrCode(t, err); got != errcode.ErrAssetNotFound.Code {
			t.Fatalf("封面应 404，实际 %d", got)
		}
	})

	t.Run("素材种类与变体不匹配：404，且不会去找处理服务", func(t *testing.T) {
		for _, tc := range []struct{ kind, variant string }{{"image", "poster"}, {"video", "thumb"}, {"audio", "thumb"}, {"audio", "poster"}} {
			res := &fakeVariantResolver{targets: map[string]VariantTarget{"thumb": {URL: "u"}, "poster": {URL: "u"}}}
			svc, _ := newSvc(tc.kind, res)
			_, err := svc.ResolveVariant(ctx, key, tc.variant, false)
			if got := assetErrCode(t, err); got != errcode.ErrAssetNotFound.Code || res.calls != 0 {
				t.Errorf("%s + %s：期望 404 且不调用解析器，实际 %d，调用 %d 次", tc.kind, tc.variant, got, res.calls)
			}
		}
	})

	t.Run("变体取值非法 / 素材不存在 / key 非法：统一 404", func(t *testing.T) {
		svc, _ := newSvc("image", &fakeVariantResolver{})
		for _, c := range []struct{ key, variant string }{{key, "huge"}, {key, ""}, {"u1/none.png", "thumb"}, {"../etc/passwd", "thumb"}} {
			_, err := svc.ResolveVariant(ctx, c.key, c.variant, false)
			if got := assetErrCode(t, err); got != errcode.ErrAssetNotFound.Code {
				t.Errorf("%q %q 应 404，实际 %d", c.key, c.variant, got)
			}
		}
	})

	t.Run("存储不可用：502 业务错误", func(t *testing.T) {
		repo := newFakeAssetRepo()
		seed(repo, "image")
		reg := newFakeRegistry(1)
		reg.getErr = errors.New("decrypt failed")
		svc := NewAssetService(repo, reg, config.Storage{})
		svc.SetVariantResolver(&fakeVariantResolver{})
		_, err := svc.ResolveVariant(ctx, key, "thumb", false)
		if got := assetErrCode(t, err); got != errcode.ErrStorageUnavailable.Code {
			t.Fatalf("实际 %d", got)
		}
	})
}

func TestAssetVariantService_Schedule(t *testing.T) {
	assets := newFakeAssetRepo()
	assets.rows[5] = &model.Asset{ID: 5, Kind: "video", StorageID: 2, StorageKey: "g1/video.mp4"}
	variants := &fakeAssetVariantRepo{}
	enqueuer := &fakeVariantEnqueuer{}
	store := newFakeAssetStore()
	service := NewAssetVariantService(variants, assets, newFakeRegistry(2, objectHandle(2, store, time.Hour)), nil)
	service.SetEnqueuer(enqueuer)
	if err := service.Schedule(context.Background(), assets.rows[5]); err != nil {
		t.Fatal(err)
	}
	if variants.row == nil || variants.row.Variant != model.AssetVariantPoster || variants.row.Status != model.AssetVariantPending {
		t.Fatalf("变体记录不对：%+v", variants.row)
	}
	if len(enqueuer.ids) != 1 || enqueuer.ids[0] != variants.row.ID {
		t.Fatalf("未按变体记录入队：%v", enqueuer.ids)
	}
}

func TestAssetVariantService_ScheduleSkips(t *testing.T) {
	ctx := context.Background()
	newEnv := func(res AssetVariantProcessor) (*AssetVariantService, *fakeAssetVariantRepo, *fakeVariantEnqueuer) {
		variants, enqueuer := &fakeAssetVariantRepo{}, &fakeVariantEnqueuer{}
		svc := NewAssetVariantService(variants, newFakeAssetRepo(), newFakeRegistry(2, objectHandle(2, newFakeAssetStore(), time.Hour)), nil)
		svc.SetEnqueuer(enqueuer)
		if res != nil {
			svc.SetProcessor(res)
		}
		return svc, variants, enqueuer
	}

	t.Run("已发布图片处理服务命中：只记 not_needed，不入队", func(t *testing.T) {
		svc, variants, enqueuer := newEnv(&fakeVariantResolver{targets: map[string]VariantTarget{"thumb": {URL: "https://cdn/x"}}})
		if err := svc.Schedule(ctx, &model.Asset{ID: 7, Kind: "image", StorageID: 2, StorageKey: "k"}); err != nil {
			t.Fatal(err)
		}
		if variants.row == nil || variants.row.Status != model.AssetVariantNotNeeded || len(enqueuer.ids) != 0 {
			t.Fatalf("row=%+v queued=%v", variants.row, enqueuer.ids)
		}
	})

	t.Run("处理服务解析出错：按没有服务处理，仍入队", func(t *testing.T) {
		svc, variants, enqueuer := newEnv(&fakeVariantResolver{err: errors.New("boom")})
		if err := svc.Schedule(ctx, &model.Asset{ID: 7, Kind: "image", StorageID: 2, StorageKey: "k"}); err != nil {
			t.Fatal(err)
		}
		if variants.row.Status != model.AssetVariantPending || len(enqueuer.ids) != 1 {
			t.Fatalf("row=%+v queued=%v", variants.row, enqueuer.ids)
		}
	})

	t.Run("音频等非图片视频素材：什么都不做", func(t *testing.T) {
		svc, variants, enqueuer := newEnv(nil)
		if err := svc.Schedule(ctx, &model.Asset{ID: 7, Kind: "audio", StorageID: 2, StorageKey: "k"}); err != nil {
			t.Fatal(err)
		}
		if variants.row != nil || len(enqueuer.ids) != 0 {
			t.Fatalf("row=%+v queued=%v", variants.row, enqueuer.ids)
		}
	})
}

func TestAssetVariantService_AwaitKey(t *testing.T) {
	newSvc := func(row *model.AssetVariant, readyAfter int) (*AssetVariantService, *fakeAssetVariantRepo) {
		variants := &fakeAssetVariantRepo{row: row, readyAfterGets: readyAfter}
		svc := NewAssetVariantService(variants, newFakeAssetRepo(), newFakeRegistry(2, objectHandle(2, newFakeAssetStore(), time.Hour)), nil)
		svc.SetAwait(300*time.Millisecond, 10*time.Millisecond)
		return svc, variants
	}
	row := func(status string) *model.AssetVariant {
		return &model.AssetVariant{ID: 1, AssetID: 5, Variant: "poster", Status: status, StorageKey: "_variants/v1/x.jpg"}
	}

	t.Run("已就绪：立刻返回，不等待", func(t *testing.T) {
		svc, repo := newSvc(row(model.AssetVariantReady), 0)
		if key, ok := svc.AwaitKey(context.Background(), 5, "poster"); !ok || key != "_variants/v1/x.jpg" || repo.gets != 1 {
			t.Fatalf("key=%q ok=%v gets=%d", key, ok, repo.gets)
		}
	})

	t.Run("生成中：等到 worker 完成后返回派生 key", func(t *testing.T) {
		svc, repo := newSvc(row(model.AssetVariantPending), 4)
		start := time.Now()
		key, ok := svc.AwaitKey(context.Background(), 5, "poster")
		if !ok || key != "_variants/v1/late.jpg" || repo.gets < 4 {
			t.Fatalf("key=%q ok=%v gets=%d", key, ok, repo.gets)
		}
		if time.Since(start) > 250*time.Millisecond {
			t.Errorf("就绪后应马上返回，实际等了 %v", time.Since(start))
		}
	})

	t.Run("运行中同样要等", func(t *testing.T) {
		svc, _ := newSvc(row(model.AssetVariantRunning), 2)
		if _, ok := svc.AwaitKey(context.Background(), 5, "poster"); !ok {
			t.Fatal("running 状态应继续等待")
		}
	})

	t.Run("没有记录 / 已失败 / 不需要生成：立刻放弃，不占着请求", func(t *testing.T) {
		for name, r := range map[string]*model.AssetVariant{"没有记录": nil, "失败": row(model.AssetVariantFailed), "不需要": row(model.AssetVariantNotNeeded)} {
			svc, repo := newSvc(r, 0)
			start := time.Now()
			if _, ok := svc.AwaitKey(context.Background(), 5, "poster"); ok || time.Since(start) > 100*time.Millisecond || repo.gets > 1 {
				t.Errorf("%s：应立刻返回 false（耗时 %v，查询 %d 次）", name, time.Since(start), repo.gets)
			}
		}
	})

	t.Run("一直没生成好：到上限就放弃", func(t *testing.T) {
		svc, _ := newSvc(row(model.AssetVariantPending), 0)
		start := time.Now()
		if _, ok := svc.AwaitKey(context.Background(), 5, "poster"); ok {
			t.Fatal("不应返回就绪")
		}
		if d := time.Since(start); d < 250*time.Millisecond || d > time.Second {
			t.Errorf("应等到约 300ms 上限，实际 %v", d)
		}
	})

	t.Run("浏览器取消请求：马上停止等待", func(t *testing.T) {
		svc, _ := newSvc(row(model.AssetVariantPending), 0)
		ctx, cancel := context.WithCancel(context.Background())
		time.AfterFunc(30*time.Millisecond, cancel)
		start := time.Now()
		if _, ok := svc.AwaitKey(ctx, 5, "poster"); ok || time.Since(start) > 200*time.Millisecond {
			t.Fatalf("取消后应尽快返回 false，耗时 %v", time.Since(start))
		}
	})
}
