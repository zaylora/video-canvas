package service_test

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	. "video-canvas/internal/service"

	"github.com/gin-gonic/gin"

	"video-canvas/internal/config"
	"video-canvas/internal/handler"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/videoframe"
	"video-canvas/internal/storage"
)

// variantLocalEnv 用真实本地存储和真实 ffmpeg 走完整条路径：入队 → worker 处理 → /files?v= 直出派生 JPEG。
type variantLocalEnv struct {
	assets   *AssetService
	variants *fakeAssetVariantRepo
	svc      *AssetVariantService
	local    *storage.LocalStorage
	enqueuer *fakeVariantEnqueuer
	repo     *fakeAssetRepo
}

func newVariantLocalEnv(t *testing.T) *variantLocalEnv {
	t.Helper()
	if !videoframe.New(videoframe.Options{}).Available() {
		t.Skip("本机没有 ffmpeg / ffprobe，跳过真实取帧测试")
	}
	local, err := storage.NewLocal(config.LocalStorage{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	h := &storage.Handle{ID: 2, Version: 1, Provider: storage.ProviderLocal, Storage: local}
	repo := newFakeAssetRepo()
	reg := newFakeRegistry(2, h)
	variants, enqueuer := &fakeAssetVariantRepo{}, &fakeVariantEnqueuer{}
	svc := NewAssetVariantService(variants, repo, reg, videoframe.New(videoframe.Options{}))
	svc.SetEnqueuer(enqueuer)
	assets := NewAssetService(repo, reg, config.Storage{})
	svc.SetAssetScheduler(assets)
	return &variantLocalEnv{assets: assets, variants: variants, svc: svc, local: local, enqueuer: enqueuer, repo: repo}
}

// seed 把 data 写成本地存储里的源素材并登记素材行。
func (e *variantLocalEnv) seed(t *testing.T, id uint64, kind, key string, data []byte) *model.Asset {
	t.Helper()
	if err := e.local.Put(context.Background(), key, bytes.NewReader(data), int64(len(data)), ""); err != nil {
		t.Fatal(err)
	}
	a := &model.Asset{ID: id, UserID: 1, Kind: kind, StorageID: 2, StorageKey: key}
	e.repo.rows[id] = a
	return a
}

func (e *variantLocalEnv) get(t *testing.T, key, variant string) *httptest.ResponseRecorder {
	t.Helper()
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.GET("/files/*filepath", handler.NewFilesHandler(e.assets))
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/files/"+key+"?v="+variant, nil))
	return w
}

func decodeJPEG(t *testing.T, data []byte) image.Config {
	t.Helper()
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		t.Fatalf("派生对象不是可解码的 JPEG：%v", err)
	}
	return cfg
}

func TestAssetVariant_LocalStorageImageThumb(t *testing.T) {
	env := newVariantLocalEnv(t)
	src := image.NewRGBA(image.Rect(0, 0, 2000, 1000))
	for x := 0; x < 2000; x++ {
		for y := 0; y < 1000; y++ {
			src.Set(x, y, color.RGBA{R: uint8(x % 256), G: uint8(y % 256), B: 90, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, src); err != nil {
		t.Fatal(err)
	}
	const key = "u1/202612/big.png"
	a := env.seed(t, 5, "image", key, buf.Bytes())

	// 预生成之前：缩略图回原图，浏览器仍能显示
	w := env.get(t, key, "thumb")
	if w.Code != http.StatusOK || w.Body.Len() != buf.Len() {
		t.Fatalf("未预生成时应直出原图：%d %d 字节", w.Code, w.Body.Len())
	}

	if err := env.svc.Schedule(context.Background(), a); err != nil || len(env.enqueuer.ids) != 1 {
		t.Fatalf("入库后应入队：err=%v ids=%v", err, env.enqueuer.ids)
	}
	if err := env.svc.Handle(context.Background(), env.enqueuer.ids[0]); err != nil {
		t.Fatal(err)
	}

	w = env.get(t, key, "thumb")
	if w.Code != http.StatusOK {
		t.Fatalf("预生成后应直出派生图：%d", w.Code)
	}
	cfg := decodeJPEG(t, w.Body.Bytes())
	if cfg.Width != 512 || cfg.Height != 256 {
		t.Errorf("2000x1000 应缩成 512x256 保持比例，实际 %dx%d", cfg.Width, cfg.Height)
	}
	if w.Body.Len() >= buf.Len() {
		t.Errorf("缩略图应比原图小：%d >= %d", w.Body.Len(), buf.Len())
	}
	if w.Header().Get("Cache-Control") == "" {
		t.Error("派生对象内容不可变，应带缓存头")
	}
}

func TestAssetVariant_LocalStorageVideoPoster(t *testing.T) {
	env := newVariantLocalEnv(t)
	dir := t.TempDir()
	mp4 := filepath.Join(dir, "clip.mp4")
	out, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=1280x720:rate=10:duration=1",
		"-pix_fmt", "yuv420p", "-y", mp4).CombinedOutput()
	if err != nil {
		t.Skipf("本机 ffmpeg 无法生成测试视频：%v %s", err, out)
	}
	data := mustReadFile(t, mp4)
	const key = "u1/202612/clip.mp4"
	a := env.seed(t, 6, "video", key, data)

	// 预生成之前：封面 404，前端显示占位
	if w := env.get(t, key, "poster"); w.Code != http.StatusNotFound {
		t.Fatalf("未预生成时封面应 404：%d", w.Code)
	}

	if err := env.svc.Schedule(context.Background(), a); err != nil || len(env.enqueuer.ids) != 1 {
		t.Fatalf("入库后应入队：err=%v ids=%v", err, env.enqueuer.ids)
	}
	if err := env.svc.Handle(context.Background(), env.enqueuer.ids[0]); err != nil {
		t.Fatal(err)
	}

	w := env.get(t, key, "poster")
	if w.Code != http.StatusOK {
		t.Fatalf("预生成后封面应直出：%d", w.Code)
	}
	cfg := decodeJPEG(t, w.Body.Bytes())
	if cfg.Width != 512 || cfg.Height != 288 {
		t.Errorf("1280x720 应缩成 512x288，实际 %dx%d", cfg.Width, cfg.Height)
	}
}

func TestAssetVariant_UndecodableSourceKeepsFallback(t *testing.T) {
	env := newVariantLocalEnv(t)
	const key = "u1/202612/broken.png"
	a := env.seed(t, 7, "image", key, []byte("not an image at all"))
	if err := env.svc.Schedule(context.Background(), a); err != nil {
		t.Fatal(err)
	}
	if err := env.svc.Handle(context.Background(), env.enqueuer.ids[0]); err != nil {
		t.Fatalf("无法解码是永久失败，不应让队列重试：%v", err)
	}
	if env.variants.lastErr != "decode" {
		t.Fatalf("应记录 decode：%q", env.variants.lastErr)
	}
	w := env.get(t, key, "thumb")
	if w.Code != http.StatusOK || w.Body.String() != "not an image at all" {
		t.Fatalf("预生成失败时图片应回原图：%d %q", w.Code, w.Body.String())
	}
}

func mustReadFile(t *testing.T, path string) []byte {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// 上传白名单里的常见格式都要能预生成：样本由本机 ffmpeg 现场生成，编码器缺失的格式跳过。
func TestAssetVariant_LocalStorageFormats(t *testing.T) {
	cases := []struct {
		name, kind, file string
		args             []string
	}{
		{"jpeg", "image", "a.jpg", []string{"-frames:v", "1"}},
		{"webp", "image", "a.webp", []string{"-frames:v", "1"}},
		{"gif", "image", "a.gif", []string{"-frames:v", "3"}},
		{"mp4", "video", "a.mp4", []string{"-pix_fmt", "yuv420p"}},
		{"mov", "video", "a.mov", []string{"-pix_fmt", "yuv420p"}},
		{"webm", "video", "a.webm", []string{"-c:v", "libvpx", "-pix_fmt", "yuv420p"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			env := newVariantLocalEnv(t)
			path := filepath.Join(t.TempDir(), c.file)
			args := append([]string{"-v", "error", "-f", "lavfi", "-i", "testsrc=size=1024x768:rate=10:duration=1"}, c.args...)
			if out, err := exec.Command("ffmpeg", append(args, "-y", path)...).CombinedOutput(); err != nil {
				t.Skipf("本机 ffmpeg 不能生成 %s 样本：%v %s", c.name, err, out)
			}
			key := "u1/202612/" + c.file
			a := env.seed(t, 8, c.kind, key, mustReadFile(t, path))
			if err := env.svc.Schedule(context.Background(), a); err != nil {
				t.Fatal(err)
			}
			if err := env.svc.Handle(context.Background(), env.enqueuer.ids[0]); err != nil {
				t.Fatalf("预生成失败：%v（记录 %q）", err, env.variants.lastErr)
			}
			variant := "thumb"
			if c.kind == "video" {
				variant = "poster"
			}
			w := env.get(t, key, variant)
			if w.Code != http.StatusOK {
				t.Fatalf("应直出派生图：%d", w.Code)
			}
			if cfg := decodeJPEG(t, w.Body.Bytes()); cfg.Width != 512 || cfg.Height != 384 {
				t.Errorf("1024x768 应缩成 512x384，实际 %dx%d", cfg.Width, cfg.Height)
			}
		})
	}
}

func TestOverviewLocalDimensions(t *testing.T) {
	env := newVariantLocalEnv(t)
	const key = "u1/example.mp4"
	// 存储里只放一张标准封面，避免 worker 误读原视频也能通过测试。
	env.repo.rows[6] = &model.Asset{ID: 6, UserID: 1, Kind: "video", StorageID: 2, StorageKey: key}
	var body bytes.Buffer
	if err := jpeg.Encode(&body, image.NewRGBA(image.Rect(0, 0, 512, 288)), nil); err != nil {
		t.Fatal(err)
	}
	rows := &overviewRows{fakeAssetVariantRepo: env.variants, standard: &model.AssetVariant{ID: 7, AssetID: 6, StorageID: 2, StorageKey: "_variants/v1/poster.jpg", Status: model.AssetVariantReady, Variant: "poster"}}
	if err := env.local.Put(t.Context(), rows.standard.StorageKey, &body, int64(body.Len()), "image/jpeg"); err != nil {
		t.Fatal(err)
	}
	reg := newFakeRegistry(2, &storage.Handle{ID: 2, Version: 1, Provider: storage.ProviderLocal, Storage: env.local})
	worker := NewAssetVariantService(rows, env.repo, reg, nil)
	worker.SetEnqueuer(env.enqueuer)
	worker.SetAssetScheduler(env.assets)
	const overview = "poster&size=overview"
	first := env.get(t, key, overview)
	if first.Code != 200 || first.Header().Get("Cache-Control") != "private, max-age=60" || len(env.enqueuer.ids) != 1 || decodeJPEG(t, first.Body.Bytes()).Width != 512 {
		t.Fatalf("应返回临时标准封面，同时入队：%d %v", first.Code, env.enqueuer.ids)
	}
	if err := worker.Handle(t.Context(), env.enqueuer.ids[0]); err != nil {
		t.Fatal(err)
	}
	small := env.get(t, key, overview)
	cfg := decodeJPEG(t, small.Body.Bytes())
	if cfg.Width != 128 || cfg.Height != 72 || small.Body.Len() >= first.Body.Len() {
		t.Fatalf("512×288 海报应派生 128×72 远景图：%dx%d，%d / %d 字节", cfg.Width, cfg.Height, small.Body.Len(), first.Body.Len())
	}
	normal := env.get(t, key, "poster")
	if !bytes.Equal(normal.Body.Bytes(), first.Body.Bytes()) {
		t.Fatal("标准封面内容不应被改写")
	}
}
