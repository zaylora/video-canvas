package service

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"time"

	"go.uber.org/zap"

	"video-canvas/internal/imageproc"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/logger"
	"video-canvas/internal/pkg/videoframe"
	"video-canvas/internal/repository"
	"video-canvas/internal/storage"
)

const (
	variantPublicMaxAge   = 24 * time.Hour
	variantFallbackMaxAge = 60 * time.Second
)

// AssetVariantResolver 为素材变体解析处理服务地址。
type AssetVariantResolver interface {
	// Resolve 按请求规格在签名前生成独立的处理指令。
	Resolve(ctx context.Context, storageID uint64, h *storage.Handle, key, variant string, overview bool) (VariantTarget, bool, error)
}

var _ AssetVariantResolver = (*ImageProcessorService)(nil)

// SetVariantResolver 设置缩略图和视频封面的厂商处理服务解析器。
func (s *AssetService) SetVariantResolver(r AssetVariantResolver) { s.variants = r }

// ResolveVariant 决定素材变体的响应。厂商服务优先，未命中时只读取已经预生成的派生对象。
func (s *AssetService) ResolveVariant(ctx context.Context, key, variant string, overview bool) (*FileTarget, error) {
	// 1. 先校验变体和素材类型，避免把任意 URL 当作图像处理参数。
	if variant != imageproc.VariantThumb && variant != imageproc.VariantPoster {
		return nil, errcode.ErrAssetNotFound
	}
	a, h, err := s.lookupFile(ctx, key)
	if err != nil {
		return nil, err
	}
	if (variant == imageproc.VariantThumb && a.Kind != "image") || (variant == imageproc.VariantPoster && a.Kind != "video") {
		return nil, errcode.ErrAssetNotFound
	}
	// 2. 优先用厂商处理地址。远景和普通预览独立签名。
	if s.variants != nil {
		target, ok, resolveErr := s.variants.Resolve(ctx, a.StorageID, h, key, variant, overview)
		if resolveErr != nil {
			logger.Warn("生成素材变体地址失败，已回退", zap.Uint64("storage_id", a.StorageID), zap.String("variant", variant), zap.Error(resolveErr))
		} else if ok {
			return &FileTarget{RedirectURL: target.URL, MaxAge: variantMaxAge(h, target)}, nil
		}
	}
	// 3. 远景只能使用已就绪的图，不等视频取帧，也不自动拉取原图。
	if overview {
		return s.overviewTarget(ctx, h, a)
	}
	if s.variantScheduler == nil {
		return s.variantFallback(ctx, h, key, a, variant)
	}
	derivedKey, ok := s.variantScheduler.ReadyKey(ctx, a.ID, variant)
	if !ok && variant == imageproc.VariantPoster {
		// 封面没有原图可回退：刚上传的视频还在生成时，挂住请求等它完成，浏览器的 <img> 一直处于加载中，不会先显示占位
		derivedKey, ok = s.variantScheduler.AwaitKey(ctx, a.ID, variant)
	}
	if ok {
		return s.targetOf(ctx, h, derivedKey, &model.Asset{StorageID: h.ID, StorageKey: derivedKey, Kind: "image"})
	}
	return s.variantFallback(ctx, h, a.StorageKey, a, variant)
}

func (s *AssetService) variantFallback(ctx context.Context, h *storage.Handle, key string, a *model.Asset, variant string) (*FileTarget, error) {
	if variant == imageproc.VariantPoster {
		return nil, errcode.ErrAssetNotFound
	}
	target, err := s.targetOf(ctx, h, key, a)
	if err != nil {
		return nil, err
	}
	if target.MaxAge > variantFallbackMaxAge {
		target.MaxAge = variantFallbackMaxAge
	}
	return target, nil
}

func variantMaxAge(h *storage.Handle, target VariantTarget) time.Duration {
	if !target.Signed {
		return variantPublicMaxAge
	}
	if h.SignedTTL <= 0 {
		return time.Hour / 4
	}
	return h.SignedTTL / 4
}

const (
	assetVariantWidth   = 512
	overviewWidth       = 128
	assetVariantMaxRead = 512 << 20
	assetVariantVersion = "v1"
)

// AssetVariantScheduler 在素材入库后安排异步变体预生成。
type AssetVariantScheduler interface {
	// Schedule 为图片或视频素材创建变体记录并入队，调度失败不能影响源素材成功。
	Schedule(ctx context.Context, asset *model.Asset) error
	// ReadyKey 返回已预生成完成的派生对象 key；未生成、生成中或失败都返回 false，调用方按回退处理。
	ReadyKey(ctx context.Context, assetID uint64, variant string) (string, bool)
	// PreviewKey 读取远景或标准预览，缺少时尝试异步补图。第二个返回值表示是否命中请求规格。
	PreviewKey(ctx context.Context, asset *model.Asset, overview bool) (string, bool)
	// AwaitKey 同 ReadyKey，但变体还在排队或生成时会等它完成（有上限）。
	// 没有记录、已失败或不需要生成时立刻返回 false，不占着请求。
	AwaitKey(ctx context.Context, assetID uint64, variant string) (string, bool)
}

// SetVariantScheduler 设置素材入库后的异步变体预生成器。
func (s *AssetService) SetVariantScheduler(scheduler AssetVariantScheduler) {
	s.variantScheduler = scheduler
}

// ScheduleVariants 在素材行提交后安排缩略图 / 封面的异步预生成。预生成是源素材的旁路能力：
// 没有配置调度器时什么都不做，入队失败只记日志，绝不能让上传或生成产物回滚。
func (s *AssetService) ScheduleVariants(ctx context.Context, asset *model.Asset) {
	if s.variantScheduler == nil || asset == nil {
		return
	}
	if err := s.variantScheduler.Schedule(ctx, asset); err != nil {
		logger.Warn("素材变体预生成入队失败", zap.Uint64("asset_id", asset.ID), zap.Error(err))
	}
}

// AssetVariantRepo 是变体状态的数据访问接口。
type AssetVariantRepo interface {
	// CreatePending 幂等创建记录，并在同一事务里为待处理记录入队。
	CreatePending(ctx context.Context, v *model.AssetVariant, enqueue repository.AssetVariantEnqueuer) error
	// Get 按素材和变体读取记录，不存在返回 repository.ErrNotFound。
	Get(ctx context.Context, assetID uint64, variant string, out *model.AssetVariant) error
	// GetByID 按主键读取变体记录。
	GetByID(ctx context.Context, id uint64) (*model.AssetVariant, error)
	// MarkRunning 抢占一条变体任务。
	MarkRunning(ctx context.Context, id uint64) (*model.AssetVariant, error)
	// MarkReady 标记派生对象已写入。
	MarkReady(ctx context.Context, id, storageID uint64, key string) error
	// MarkFailed 记录失败并安排重试。
	MarkFailed(ctx context.Context, id uint64, message string, next time.Time) error
	// DeleteByAsset 删除素材的全部变体记录。
	DeleteByAsset(ctx context.Context, assetID uint64) error
}

// AssetVariantAssetRepo 是变体读取源素材的最小接口。
type AssetVariantAssetRepo interface {
	// GetByIDAnyUser 读取源素材，不按用户过滤，由内部队列使用。
	GetByIDAnyUser(ctx context.Context, id uint64) (*model.Asset, error)
}

// AssetVariantStores 是变体读取和写入素材存储的接口。
type AssetVariantStores interface {
	// Get 按素材记录的存储 id 返回句柄。
	Get(ctx context.Context, id uint64) (*storage.Handle, error)
}

// AssetVariantProcessor 用于判断当前存储是否已有厂商变体服务。
type AssetVariantProcessor = AssetVariantResolver

// AssetVariantService 负责把素材变体异步生成到素材所属存储。
type AssetVariantService struct {
	variants  AssetVariantRepo
	assets    AssetVariantAssetRepo
	stores    AssetVariantStores
	processor AssetVariantProcessor
	frames    VariantFrameExtractor
	enqueuer  repository.AssetVariantEnqueuer

	awaitMax   time.Duration // AwaitKey 最多等多久
	awaitEvery time.Duration // AwaitKey 查询记录的间隔
}

// VariantFrameExtractor 是变体生成依赖的取帧能力，生产环境由 videoframe.Extractor 提供。
type VariantFrameExtractor interface {
	// Available 报告 ffmpeg 是否可用。
	Available() bool
	// Frame 取 src 在 at 秒处的一帧，图片源取到的就是图片本身。
	Frame(ctx context.Context, src string, at float64, o videoframe.FrameOpts) ([]byte, error)
}

var _ VariantFrameExtractor = (*videoframe.Extractor)(nil)

// NewAssetVariantService 创建素材变体服务。
func NewAssetVariantService(variants AssetVariantRepo, assets AssetVariantAssetRepo, stores AssetVariantStores, frames VariantFrameExtractor) *AssetVariantService {
	if frames == nil {
		frames = videoframe.New(videoframe.Options{MaxConcurrent: 2})
	}
	return &AssetVariantService{variants: variants, assets: assets, stores: stores, frames: frames, awaitMax: variantAwaitMax, awaitEvery: variantAwaitEvery}
}

// 封面请求最多挂多久：要小于全局 60 秒写超时，一般视频首帧几秒内就能生成完。
const (
	variantAwaitMax   = 20 * time.Second
	variantAwaitEvery = 500 * time.Millisecond
)

// SetAwait 调整 AwaitKey 的最长等待和查询间隔（测试用）。
func (s *AssetVariantService) SetAwait(maxWait, every time.Duration) {
	s.awaitMax, s.awaitEvery = maxWait, every
}

// SetProcessor 设置厂商处理服务解析器，已有厂商服务命中时跳过本地预生成。
func (s *AssetVariantService) SetProcessor(processor AssetVariantProcessor) { s.processor = processor }

// SetEnqueuer 设置 River 入队器。
func (s *AssetVariantService) SetEnqueuer(enqueuer repository.AssetVariantEnqueuer) {
	s.enqueuer = enqueuer
}

// SetAssetScheduler 将自身注册为素材服务的入库后调度器。
func (s *AssetVariantService) SetAssetScheduler(assets *AssetService) { assets.SetVariantScheduler(s) }

// Schedule 为图片或视频素材创建变体记录并入队。调度错误向上返回，由素材服务记录日志后保留源素材。
func (s *AssetVariantService) Schedule(ctx context.Context, asset *model.Asset) error {
	if asset == nil || (asset.Kind != "image" && asset.Kind != "video") || s.enqueuer == nil {
		return nil
	}
	h, err := s.stores.Get(ctx, asset.StorageID)
	if err != nil {
		return fmt.Errorf("读取素材存储失败: %w", err)
	}
	variant := variantOfKind(asset.Kind)
	status := model.AssetVariantPending
	if s.processor != nil {
		if _, ok, resolveErr := s.processor.Resolve(ctx, asset.StorageID, h, asset.StorageKey, variant, false); resolveErr == nil && ok {
			status = model.AssetVariantNotNeeded
		}
	}
	v := &model.AssetVariant{AssetID: asset.ID, Variant: variant, Status: status, StorageID: asset.StorageID}
	return s.variants.CreatePending(ctx, v, s.enqueuer)
}

// ReadyKey 只信任变体记录：状态为 ready 且记录了派生 key 才算可用，不去探测存储。
func (s *AssetVariantService) ReadyKey(ctx context.Context, assetID uint64, variant string) (string, bool) {
	var v model.AssetVariant
	if err := s.variants.Get(ctx, assetID, variant, &v); err != nil {
		return "", false
	}
	if v.Status != model.AssetVariantReady || v.StorageKey == "" {
		return "", false
	}
	return v.StorageKey, true
}

// AwaitKey 读取派生对象 key；记录是 pending / running 时轮询等待，ready 返回 key，
// 其余状态（没有记录、failed、not_needed）、超过等待上限或请求被取消都返回 false。
func (s *AssetVariantService) AwaitKey(ctx context.Context, assetID uint64, variant string) (string, bool) {
	deadline := time.NewTimer(s.awaitMax)
	defer deadline.Stop()
	for {
		var v model.AssetVariant
		if err := s.variants.Get(ctx, assetID, variant, &v); err != nil {
			return "", false
		}
		switch v.Status {
		case model.AssetVariantReady:
			return v.StorageKey, v.StorageKey != ""
		case model.AssetVariantPending, model.AssetVariantRunning:
		default:
			return "", false
		}
		select {
		case <-ctx.Done():
			return "", false
		case <-deadline.C:
			return "", false
		case <-time.After(s.awaitEvery):
		}
	}
}

// Handle 执行一条预生成任务。临时失败返回错误让 River 重试；素材已删除、源文件过大或无法解码这类
// 重试也不会好的失败只记录原因，任务正常结束。源素材始终不受变体失败影响。
func (s *AssetVariantService) Handle(ctx context.Context, variantID uint64) error {
	v, err := s.variants.MarkRunning(ctx, variantID)
	if err != nil {
		return err
	}
	if v.Status == model.AssetVariantReady || v.Status == model.AssetVariantNotNeeded {
		return nil
	}
	asset, err := s.assets.GetByIDAnyUser(ctx, v.AssetID)
	if errors.Is(err, repository.ErrNotFound) {
		return s.fail(ctx, v, failAssetNotFound, err)
	}
	if err != nil {
		return s.fail(ctx, v, failStorage, err)
	}
	h, err := s.stores.Get(ctx, asset.StorageID)
	if err != nil {
		return s.fail(ctx, v, failStorage, err)
	}
	data, err := s.generate(ctx, h, asset, v.Variant)
	if err != nil {
		return s.fail(ctx, v, variantError(err), err)
	}
	key := variantKey(asset.StorageID, asset.StorageKey, v.Variant)
	if err := h.Storage.Put(ctx, key, bytes.NewReader(data), int64(len(data)), "image/jpeg"); err != nil {
		return s.fail(ctx, v, failStorage, err)
	}
	return s.variants.MarkReady(ctx, v.ID, h.ID, key)
}

// VariantKey 返回派生对象的稳定 key。
func VariantKey(storageID uint64, sourceKey, variant string) string {
	return variantKey(storageID, sourceKey, variant)
}

func variantKey(storageID uint64, sourceKey, variant string) string {
	sum := sha256.Sum256([]byte(fmt.Sprintf("%s\x00%d\x00%s\x00%s", assetVariantVersion, storageID, sourceKey, variant)))
	return "_variants/" + assetVariantVersion + "/" + hex.EncodeToString(sum[:]) + ".jpg"
}

func variantOfKind(kind string) string {
	if kind == "video" {
		return model.AssetVariantPoster
	}
	return model.AssetVariantThumb
}

// 失败分类写入 asset_variants.last_error 和日志，不含 ffmpeg 原始输出。
const (
	failAssetNotFound = "asset_not_found"
	failStorage       = "storage"
	failTooLarge      = "source_too_large"
	failDecode        = "decode"
	failTimeout       = "timeout"
	failUnavailable   = "unavailable"
	failProcessing    = "processing"
)

var (
	errVariantStorage  = errors.New("读写素材存储失败")
	errVariantTooLarge = errors.New("素材超过预生成大小上限")
)

// posterRetryAt 是首帧没有画面时的第二个取帧时间点，应对时间戳不从 0 开始的视频。
const posterRetryAt = 0.1

func (s *AssetVariantService) generate(ctx context.Context, h *storage.Handle, asset *model.Asset, variant string) ([]byte, error) {
	source, width := asset.StorageKey, assetVariantWidth
	if variant == model.AssetVariantOverview {
		// 即使标准图在排队期间已被清理，也不能退回读取整段原视频。
		key, ok := s.ReadyKey(ctx, asset.ID, variantOfKind(asset.Kind))
		if !ok {
			return nil, errVariantStorage
		}
		source, width = key, overviewWidth
	}
	name, err := s.stageSource(ctx, h, source)
	if err != nil {
		return nil, err
	}
	defer os.Remove(name)
	if !s.frames.Available() {
		return nil, videoframe.ErrUnavailable
	}
	opts := videoframe.FrameOpts{Format: videoframe.JPEG, MaxEdge: width}
	data, err := s.frames.Frame(ctx, name, 0, opts)
	if variant == model.AssetVariantPoster && errors.Is(err, videoframe.ErrNoFrame) {
		data, err = s.frames.Frame(ctx, name, posterRetryAt, opts)
	}
	return data, err
}

// stageSource 把源对象流式写入临时文件，超过上限时中止。调用方负责删除返回的文件。
func (s *AssetVariantService) stageSource(ctx context.Context, h *storage.Handle, key string) (string, error) {
	src, err := h.Storage.Open(ctx, key)
	if err != nil {
		return "", fmt.Errorf("%w: %w", errVariantStorage, err)
	}
	defer src.Close()
	tmp, err := os.CreateTemp("", "asset-variant-*")
	if err != nil {
		return "", err
	}
	name := tmp.Name()
	written, copyErr := io.Copy(tmp, io.LimitReader(src, assetVariantMaxRead+1))
	closeErr := tmp.Close()
	switch {
	case copyErr != nil:
		_ = os.Remove(name)
		return "", fmt.Errorf("%w: %w", errVariantStorage, copyErr)
	case closeErr != nil:
		_ = os.Remove(name)
		return "", closeErr
	case written > assetVariantMaxRead:
		_ = os.Remove(name)
		return "", errVariantTooLarge
	}
	return name, nil
}

// fail 记录失败原因。永久失败（重试也不会好）返回 nil 让任务结束，其余返回原错误交给 River 重试。
func (s *AssetVariantService) fail(ctx context.Context, v *model.AssetVariant, category string, err error) error {
	logger.Warn("素材变体预生成失败", zap.Uint64("variant_id", v.ID), zap.Uint64("asset_id", v.AssetID), zap.String("variant", v.Variant), zap.String("reason", category), zap.Error(err))
	if markErr := s.variants.MarkFailed(ctx, v.ID, category, time.Now().Add(time.Minute)); markErr != nil {
		return fmt.Errorf("记录素材变体失败状态失败: %w", markErr)
	}
	if category == failAssetNotFound || category == failTooLarge || category == failDecode {
		return nil
	}
	return err
}

func variantError(err error) string {
	switch {
	case errors.Is(err, errVariantStorage):
		return failStorage
	case errors.Is(err, errVariantTooLarge):
		return failTooLarge
	case errors.Is(err, videoframe.ErrUnavailable):
		return failUnavailable
	case errors.Is(err, videoframe.ErrTimeout):
		return failTimeout
	case errors.Is(err, videoframe.ErrNoFrame), errors.Is(err, videoframe.ErrDecode):
		return failDecode
	}
	return failProcessing
}

var _ AssetVariantScheduler = (*AssetVariantService)(nil)
