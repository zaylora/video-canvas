package service

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"time"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/repository"
)

// StorageQuotaRepo 提供存储配额服务需要的仓储操作。
type StorageQuotaRepo interface {
	Snapshot(context.Context, uint64) (model.StorageQuotaSnapshot, error)
	PersonalInventory(context.Context, uint64, model.StorageInventoryFilter) ([]model.StorageInventoryItem, error)
	AccountInventory(context.Context, uint64, uint64) ([]model.StorageInventoryItem, error)
	AccountMaterials(context.Context, uint64, uint64, model.AccountStorageMaterialFilter) (model.AccountStorageMaterialPage, error)
	Policies(context.Context) (model.StorageQuotaPolicies, error)
	PolicyHistory(context.Context, uint64) ([]model.StorageQuotaPolicy, error)
	SaveDraft(context.Context, uint64, uint64, uint64, *int64, map[string]model.StorageQuotaPlan, string) (model.StorageQuotaPolicy, error)
	Preview(context.Context, uint64, uint64, *time.Time) (model.StorageQuotaPreview, error)
	Publish(context.Context, uint64, uint64, string, string) (model.StorageQuotaPolicy, error)
	CancelPolicy(context.Context, uint64, uint64, string) error
	CanManageAccount(context.Context, uint64) (bool, error)
	AccountAsAdmin(context.Context, uint64, uint64) (model.StorageQuotaAccount, error)
	SetEntitlementAsAdmin(context.Context, uint64, model.StorageQuotaAccountRequest) (model.StorageQuotaEntitlement, error)
	Audit(context.Context, *uint64, uint64, string) ([]model.StorageQuotaAudit, error)
}

// StorageQuotaService 管理策略和账号配额。
type StorageQuotaService struct{ repo StorageQuotaRepo }

// PersonalInventory lists assets owned and charged to the signed-in account.
func (s *StorageQuotaService) PersonalInventory(ctx context.Context, userID uint64, filter model.StorageInventoryFilter) ([]model.StorageInventoryItem, error) {
	return s.repo.PersonalInventory(ctx, userID, filter)
}

// AccountInventory lists redacted storage metadata for an authorized operator.
func (s *StorageQuotaService) AccountInventory(ctx context.Context, actorID, userID uint64) ([]model.StorageInventoryItem, error) {
	items, err := s.repo.AccountInventory(ctx, actorID, userID)
	return items, storageQuotaError(err)
}

// AccountMaterials 查询指定账号的脱敏素材占用。
func (s *StorageQuotaService) AccountMaterials(ctx context.Context, actorID, userID uint64, filter model.AccountStorageMaterialFilter) (model.AccountStorageMaterialPage, error) {
	page, err := s.repo.AccountMaterials(ctx, actorID, userID, filter)
	return page, storageQuotaError(err)
}

// NewStorageQuotaService 组装存储配额服务。
func NewStorageQuotaService(repo StorageQuotaRepo) *StorageQuotaService {
	return &StorageQuotaService{repo: repo}
}

func storageQuotaError(err error) error {
	switch {
	case errors.Is(err, repository.ErrStorageQuotaInvalid):
		return errcode.ErrInvalidParams.WithMsg("配额、套餐、时间或原因不符合要求")
	case errors.Is(err, repository.ErrStorageQuotaForbidden):
		return errcode.ErrForbidden
	case errors.Is(err, repository.ErrNotFound):
		return errcode.ErrUserNotFound
	case errors.Is(err, repository.ErrRevisionConflict):
		return errcode.ErrStorageQuotaConflict
	case errors.Is(err, repository.ErrStorageQuotaExceeded):
		return personalStorageQuotaExceeded(err)
	case errors.Is(err, repository.ErrStorageProjectQuotaExceeded):
		return errcode.ErrProjectStorageQuotaExceeded
	default:
		return err
	}
}

func storageDeliveryError(err error) error {
	return redactStorageQuotaError(err, errcode.ErrProjectStorageQuotaExceeded.WithMsg("接收方存储空间不足，无法交付"))
}

func redactStorageQuotaError(err error, replacement *errcode.Error) error {
	var business *errcode.Error
	if errors.Is(err, repository.ErrStorageQuotaExceeded) ||
		(errors.As(err, &business) && business.Code == errcode.ErrStorageQuotaExceeded.Code) {
		return replacement
	}
	return err
}

func personalStorageQuotaExceeded(err error) *errcode.Error {
	var exceeded *repository.StorageQuotaAccountError
	if !errors.As(err, &exceeded) {
		return errcode.ErrStorageQuotaExceeded
	}
	return errcode.ErrStorageQuotaExceeded.WithMsg(fmt.Sprintf("存储空间不足，本次需要 %d 字节，当前可用 %d 字节", exceeded.RequiredBytes, exceeded.AvailableBytes)).
		WithData(map[string]string{"required_bytes": strconv.FormatInt(exceeded.RequiredBytes, 10),
			"available_bytes": strconv.FormatInt(exceeded.AvailableBytes, 10)})
}

// Snapshot 读取同一时点的额度和用量。
func (s *StorageQuotaService) Snapshot(ctx context.Context, userID uint64) (model.StorageQuotaSnapshot, error) {
	result, err := s.repo.Snapshot(ctx, userID)
	return result, storageQuotaError(err)
}

// Policies 查询活动、草稿、待生效和近期历史策略。
func (s *StorageQuotaService) Policies(ctx context.Context) (model.StorageQuotaPolicies, error) {
	result, err := s.repo.Policies(ctx)
	return result, storageQuotaError(err)
}

// SaveDraft 按活动版本和草稿修订保存策略草稿。
func (s *StorageQuotaService) SaveDraft(ctx context.Context, actor uint64, req model.StorageQuotaDraftRequest) (model.StorageQuotaPolicy, error) {
	draft, err := s.repo.SaveDraft(ctx, actor, req.DraftID, req.BaseID, req.DefaultBytes, req.Plans, req.Reason)
	return draft, storageQuotaError(err)
}

// PolicyHistory 按版本游标查询策略历史。
func (s *StorageQuotaService) PolicyHistory(ctx context.Context, beforeID uint64) ([]model.StorageQuotaPolicy, error) {
	rows, err := s.repo.PolicyHistory(ctx, beforeID)
	return rows, storageQuotaError(err)
}

// Preview 预估策略变动并生成限时确认凭证。
func (s *StorageQuotaService) Preview(ctx context.Context, actor uint64, req model.StorageQuotaPreviewRequest) (model.StorageQuotaPreview, error) {
	result, err := s.repo.Preview(ctx, actor, req.DraftID, req.EffectiveAt)
	return result, storageQuotaError(err)
}

// Publish 核对预览凭证并发布草稿。
func (s *StorageQuotaService) Publish(ctx context.Context, actor uint64, req model.StorageQuotaPublishRequest) (model.StorageQuotaPolicy, error) {
	result, err := s.repo.Publish(ctx, actor, req.DraftID, req.PreviewID, req.Reason)
	return result, storageQuotaError(err)
}

// Cancel 取消一项尚未生效的策略。
func (s *StorageQuotaService) Cancel(ctx context.Context, actor, policyID uint64, reason string) error {
	return storageQuotaError(s.repo.CancelPolicy(ctx, actor, policyID, reason))
}

// Account 查询指定账号的配额配置和当前用量。
func (s *StorageQuotaService) Account(ctx context.Context, actor, userID uint64) (model.StorageQuotaAccount, error) {
	result, err := s.repo.AccountAsAdmin(ctx, actor, userID)
	return result, storageQuotaError(err)
}

func (s *StorageQuotaService) authorizeAccount(ctx context.Context, actor uint64) error {
	permitted, err := s.repo.CanManageAccount(ctx, actor)
	if err == nil && !permitted {
		return errcode.ErrForbidden
	}
	return err
}

// SetAccount 保存指定账号的套餐、覆盖和临时扩容。
func (s *StorageQuotaService) SetAccount(ctx context.Context, actor uint64, req model.StorageQuotaAccountRequest) (model.StorageQuotaEntitlement, error) {
	if err := s.authorizeAccount(ctx, actor); err != nil {
		return model.StorageQuotaEntitlement{}, err
	}
	result, err := s.repo.SetEntitlementAsAdmin(ctx, actor, req)
	return result, storageQuotaError(err)
}

// Audit 查询逆序分页的配额操作记录。
func (s *StorageQuotaService) Audit(ctx context.Context, actor uint64, userID *uint64, beforeID uint64, action string) ([]model.StorageQuotaAudit, error) {
	if userID != nil {
		if err := s.authorizeAccount(ctx, actor); err != nil {
			return nil, err
		}
	}
	result, err := s.repo.Audit(ctx, userID, beforeID, action)
	return result, storageQuotaError(err)
}
