package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"strings"
	"time"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/repository"
	"video-canvas/internal/storage"
)

// StorageLifecycleRepo 定义生命周期服务使用的持久化契约。
type StorageLifecycleRepo interface {
	Policy(context.Context) (model.StorageLifecyclePolicy, error)
	SetPolicy(context.Context, uint64, model.StorageLifecyclePolicy) error
	Preview(context.Context, uint64, uint64, uint64, string, int) ([]model.StorageLifecycleItem, error)
	Items(context.Context, uint64, uint64, string, int) ([]model.StorageLifecycleItem, error)
	Events(context.Context, uint64) ([]model.StorageLifecycleAudit, error)
	Transition(context.Context, uint64, uint64, uint64, int64, string) error
	NotifyDue(context.Context) error
	AdvanceDue(context.Context) error
	ClaimDelete(context.Context) (model.StorageLifecycleItem, error)
	RecordDeleteStart(context.Context, model.StorageLifecycleItem) error
	FinishDelete(context.Context, model.StorageLifecycleItem, string) error
	PrepareBatch(context.Context, uint64, string, []uint64) (model.StorageLifecycleBatch, error)
	ConfirmBatch(context.Context, uint64, string) (int, error)
	Stats(context.Context, uint64) (model.StorageLifecycleStats, error)
	CleanupItems(context.Context, uint64, model.StorageCleanupFilter) ([]model.StorageCleanupItem, error)
	CleanupMediaAsset(context.Context, uint64, uint64) (model.Asset, error)
	CleanupDeletionTasks(context.Context, model.CleanupDeletionFilter) ([]model.StorageLifecycleItem, error)
	CleanupSummary(context.Context, uint64) (model.StorageCleanupSummary, error)
	CleanupProjects(context.Context, uint64, int) ([]model.StorageCleanupProject, error)
	StorageTrash(context.Context, uint64, model.StorageTrashFilter) (model.StorageTrashPage, error)
	PrepareTrashPurge(context.Context, uint64, []uint64, bool, ...model.StorageTrashProjectKey) (model.StorageCleanupPreview, error)
	StorageTrashReceipt(context.Context, uint64, string) (model.StorageTrashReceipt, error)
	CleanupProject(context.Context, uint64, uint64, string) (model.StorageCleanupProject, error)
	RestoreCleanupProject(context.Context, uint64, uint64, string) error
	SetCleanupHold(context.Context, uint64, uint64, string) error
	ReconciliationRegistered(context.Context, uint64, uint64, int) ([]model.Asset, error)
	ReconciliationTracked(context.Context, uint64, []string) ([]string, error)
	SaveReconciliation(context.Context, uint64, model.StorageReconciliationScan, int, model.StorageReconciliationResult, []model.StorageReconciliationFinding, []string) (model.StorageReconciliationResult, error)
	ReconciliationFindings(context.Context, model.StorageReconciliationFilter) ([]model.StorageReconciliationFinding, error)
	ReviewReconciliation(context.Context, uint64, uint64, uint64, string) error
	PrepareCleanup(context.Context, uint64, string, []uint64) (model.StorageCleanupPreview, error)
	ConfirmCleanup(context.Context, uint64, string) (int, error)
	RetryOwnerCleanup(context.Context, uint64, uint64) error
}

// StorageLifecycleService 提供试点策略、回收操作和删除处理。
type StorageLifecycleService struct {
	repo   StorageLifecycleRepo
	stores StoreRegistry
}

// NewStorageLifecycleService 创建素材生命周期服务。
func NewStorageLifecycleService(repo StorageLifecycleRepo, stores StoreRegistry) *StorageLifecycleService {
	return &StorageLifecycleService{repo: repo, stores: stores}
}

// Policy 读取当前规则。
func (s *StorageLifecycleService) Policy(ctx context.Context) (model.StorageLifecyclePolicy, error) {
	return s.repo.Policy(ctx)
}

// SetPolicy 校验试点范围并更新规则。
func (s *StorageLifecycleService) SetPolicy(ctx context.Context, actor uint64, policy model.StorageLifecyclePolicy) error {
	if policy.Mode != "observe" && policy.PilotUserID == 0 {
		return errcode.ErrInvalidParams.WithMsg("启用回收前请选择试点用户")
	}
	return lifecycleError(s.repo.SetPolicy(ctx, actor, policy))
}

// Preview 读取候选及保护原因。
func (s *StorageLifecycleService) Preview(ctx context.Context, before, owner, bucket uint64, reason string, limit int) ([]model.StorageLifecycleItem, error) {
	return s.repo.Preview(ctx, before, owner, bucket, reason, lifecyclePageLimit(limit))
}

// Items 分页读取回收与删除状态。
func (s *StorageLifecycleService) Items(ctx context.Context, owner, before uint64, state string, limit int) ([]model.StorageLifecycleItem, error) {
	return s.repo.Items(ctx, owner, before, state, lifecyclePageLimit(limit))
}

// lifecyclePageLimit 在未指定页长时沿用旧接口的 100 条默认值。
func lifecyclePageLimit(limit int) int {
	if limit <= 0 || limit > 100 {
		return 100
	}
	return limit
}

// Events 读取指定素材的生命周期审计。
func (s *StorageLifecycleService) Events(ctx context.Context, id uint64) ([]model.StorageLifecycleAudit, error) {
	return s.repo.Events(ctx, id)
}

// Stats returns the charged backlog for the requested scope.
func (s *StorageLifecycleService) Stats(ctx context.Context, owner uint64) (model.StorageLifecycleStats, error) {
	return s.repo.Stats(ctx, owner)
}

// CleanupItems 读取本人管理空间清单。
func (s *StorageLifecycleService) CleanupItems(ctx context.Context, owner uint64, filter model.StorageCleanupFilter) ([]model.StorageCleanupItem, error) {
	items, err := s.repo.CleanupItems(ctx, owner, filter)
	return items, lifecycleError(err)
}

// CleanupProjects 读取本人的最近删除项目。
func (s *StorageLifecycleService) CleanupProjects(ctx context.Context, owner uint64, offset int) ([]model.StorageCleanupProject, error) {
	projects, err := s.repo.CleanupProjects(ctx, owner, offset)
	for index := range projects {
		projects[index].ID = idcodec.Encode(projects[index].ProjectID)
	}
	return projects, err
}

// CleanupProject 返回本人项目的删除影响。
func (s *StorageLifecycleService) CleanupProject(ctx context.Context, owner, id uint64, kind string) (model.StorageCleanupProject, error) {
	project, err := s.repo.CleanupProject(ctx, owner, id, kind)
	project.ID = idcodec.Encode(id)
	return project, lifecycleError(err)
}

// SetCleanupHold 校验并变更管理员保护状态。
func (s *StorageLifecycleService) SetCleanupHold(ctx context.Context, actor, id uint64, reason string, remove bool) error {
	reason = strings.TrimSpace(reason)
	if actor == 0 || id == 0 || !remove && reason == "" {
		return errcode.ErrInvalidParams
	}
	return lifecycleError(s.repo.SetCleanupHold(ctx, actor, id, reason))
}

// RestoreCleanupProject 恢复本人的项目与关联记录。
func (s *StorageLifecycleService) RestoreCleanupProject(ctx context.Context, owner, id uint64, kind string) error {
	return lifecycleError(s.repo.RestoreCleanupProject(ctx, owner, id, kind))
}

// CleanupSummary 读取当前可清理空间摘要。
func (s *StorageLifecycleService) CleanupSummary(ctx context.Context, owner uint64) (model.StorageCleanupSummary, error) {
	return s.repo.CleanupSummary(ctx, owner)
}

// PrepareCleanup 校验清理请求并生成预览。
func (s *StorageLifecycleService) PrepareCleanup(ctx context.Context, owner uint64, action string, ids []uint64) (model.StorageCleanupPreview, error) {
	if owner == 0 || action != "trash" && action != "purge" || len(ids) == 0 || len(ids) > 100 {
		return model.StorageCleanupPreview{}, errcode.ErrInvalidParams
	}
	result, err := s.repo.PrepareCleanup(ctx, owner, action, ids)
	return result, lifecycleError(err)
}

// ConfirmCleanup 提交已确认的本人清理预览。
func (s *StorageLifecycleService) ConfirmCleanup(ctx context.Context, owner uint64, id string) (int, error) {
	if owner == 0 || id == "" {
		return 0, errcode.ErrInvalidParams
	}
	result, err := s.repo.ConfirmCleanup(ctx, owner, id)
	return result, lifecycleError(err)
}

// PrepareBatch fixes the scope and current state of an operator-reviewed batch.
func (s *StorageLifecycleService) PrepareBatch(ctx context.Context, actor uint64, kind string, ids []uint64) (model.StorageLifecycleBatch, error) {
	batch, err := s.repo.PrepareBatch(ctx, actor, kind, ids)
	return batch, lifecycleError(err)
}

// ConfirmBatch applies an operator's unexpired preview to the current state.
func (s *StorageLifecycleService) ConfirmBatch(ctx context.Context, actor uint64, id string) (int, error) {
	applied, err := s.repo.ConfirmBatch(ctx, actor, id)
	return applied, lifecycleError(err)
}

// UserAction 允许素材所有者保留或恢复自己的素材。
func (s *StorageLifecycleService) UserAction(ctx context.Context, user, id uint64, action string) error {
	if user != 0 && action == "retry" {
		return lifecycleError(s.repo.RetryOwnerCleanup(ctx, user, id))
	}
	if user == 0 || action != "keep" && action != "restore" && action != "purge" {
		return errcode.ErrInvalidParams
	}
	return lifecycleError(s.repo.Transition(ctx, user, user, id, 0, action))
}

func lifecycleError(err error) error {
	switch {
	case errors.Is(err, repository.ErrStorageLifecycleConflict):
		return errcode.ErrStorageLifecycleConflict
	case errors.Is(err, repository.ErrNotFound):
		return errcode.ErrAssetNotFound
	default:
		return err
	}
}

// Process 推进一个轮次的通知、回收与删除工作。
func (s *StorageLifecycleService) Process(ctx context.Context) error {
	advanceErr := s.repo.AdvanceDue(ctx)
	notifyErr := s.repo.NotifyDue(ctx)
	return errors.Join(advanceErr, notifyErr, s.processDeletion(ctx))
}

func (s *StorageLifecycleService) processDeletion(ctx context.Context) error {
	item, err := s.repo.ClaimDelete(ctx)
	if err != nil || item.AssetID == 0 {
		return err
	}
	work, cancel := context.WithTimeout(ctx, 30*time.Second)
	failure := s.confirmRemoval(work, item)
	cancel()
	return s.repo.FinishDelete(ctx, item, failure)
}

func (s *StorageLifecycleService) confirmRemoval(ctx context.Context, item model.StorageLifecycleItem) string {
	handle, err := s.stores.Get(ctx, item.StorageID)
	if err != nil || handle == nil || handle.ID != item.StorageID {
		return "storage_unavailable"
	}
	if validator, ok := handle.Storage.(interface{ CheckPermanentDeletion(context.Context) error }); ok {
		if err := validator.CheckPermanentDeletion(ctx); err != nil {
			return "bucket_deletion_unverified"
		}
	}
	stat, ok := handle.Storage.(storage.Statter)
	if !ok {
		return "verification_unavailable"
	}
	info, err := stat.Stat(ctx, item.StorageKey)
	if errors.Is(err, storage.ErrNotFound) {
		if item.DeleteStarted {
			return ""
		}
		return "object_missing_unverified"
	}
	if err != nil || info.Size != item.ByteSize || !verifyLifecycleDigest(ctx, handle.Storage, item) {
		return "object_identity_unverified"
	}
	if err := s.repo.RecordDeleteStart(ctx, item); err != nil {
		return "delete_start_unconfirmed"
	}
	if err := handle.Storage.Delete(ctx, item.StorageKey); err != nil {
		return "delete_failed"
	}
	if _, err := stat.Stat(ctx, item.StorageKey); !errors.Is(err, storage.ErrNotFound) {
		return "deletion_unconfirmed"
	}
	return ""
}

func verifyLifecycleDigest(ctx context.Context, store storage.Storage, item model.StorageLifecycleItem) bool {
	if item.SHA256 == "" {
		return true
	}
	object, err := store.Open(ctx, item.StorageKey)
	if err != nil {
		return false
	}
	defer func() { _ = object.Close() }()
	digest := sha256.New()
	read, err := io.Copy(digest, io.LimitReader(object, item.ByteSize))
	return err == nil && read == item.ByteSize && strings.EqualFold(item.SHA256, hex.EncodeToString(digest.Sum(nil)))
}
