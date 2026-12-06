package repository

import (
	"context"
	"database/sql"
	"errors"
	"math"
	"time"

	"gorm.io/gorm"

	"video-canvas/internal/model"
)

// ErrStorageQuotaExceeded 表示账号无法再预留所需空间。
var ErrStorageQuotaExceeded = errors.New("storage quota exceeded")

// ErrStorageQuotaInvalid 表示输入违反配额策略约束。
var ErrStorageQuotaInvalid = errors.New("invalid storage quota input")

// StorageQuotaRepository 管理配额策略、用量预留和结算。
type StorageQuotaRepository struct {
	db      *gorm.DB
	enforce bool
}

// NewStorageQuotaRepository 创建配额仓储并设置是否执行硬限制。
func NewStorageQuotaRepository(db *gorm.DB, enforce bool) *StorageQuotaRepository {
	return &StorageQuotaRepository{db: db, enforce: enforce}
}

func storageQuotaNow(tx *gorm.DB) (time.Time, error) {
	var now time.Time
	err := tx.Raw("SELECT clock_timestamp()").Scan(&now).Error
	return now, err
}

func activeStoragePolicy(tx *gorm.DB, now time.Time) (model.StorageQuotaPolicy, error) {
	var policy model.StorageQuotaPolicy
	err := tx.Where("state = 'published' AND effective_at <= ?", now).
		Order("effective_at DESC, id DESC").First(&policy).Error
	return policy, translate(err)
}

func readStorageEntitlement(tx *gorm.DB, userID uint64) (model.StorageQuotaEntitlement, error) {
	entitlement := model.StorageQuotaEntitlement{UserID: userID}
	err := tx.First(&entitlement, "user_id = ?", userID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return entitlement, nil
	}
	return entitlement, err
}

func storageAllowance(policy model.StorageQuotaPolicy, entitlement model.StorageQuotaEntitlement, now time.Time) (*int64, string, *time.Time) {
	limit, source := policy.DefaultBytes, "default"
	if plan, exists := policy.Plans[entitlement.PlanKey]; exists {
		limit, source = &plan.Bytes, "plan"
	}
	if entitlement.OverrideBytes != nil {
		limit, source = entitlement.OverrideBytes, "override"
	}
	if entitlement.GrantExpiresAt == nil || !entitlement.GrantExpiresAt.After(now) {
		return limit, source, nil
	}
	if limit != nil {
		combined := *limit + min(entitlement.GrantBytes, math.MaxInt64-*limit)
		limit = &combined
	}
	return limit, source, entitlement.GrantExpiresAt
}

func (r *StorageQuotaRepository) snapshot(tx *gorm.DB, userID uint64, policy model.StorageQuotaPolicy, now time.Time) (model.StorageQuotaSnapshot, error) {
	entitlement, err := readStorageEntitlement(tx, userID)
	if err != nil {
		return model.StorageQuotaSnapshot{}, err
	}
	return r.snapshotForEntitlement(tx, entitlement, policy, now)
}

func (r *StorageQuotaRepository) snapshotForEntitlement(tx *gorm.DB, entitlement model.StorageQuotaEntitlement, policy model.StorageQuotaPolicy, now time.Time) (model.StorageQuotaSnapshot, error) {
	var result model.StorageQuotaSnapshot
	err := tx.Raw(`SELECT LEAST(COALESCE(SUM(byte_size) FILTER (WHERE byte_size > 0), 0), 9223372036854775807)::bigint AS used_bytes,
		COUNT(*) AS asset_count, COUNT(*) FILTER (WHERE byte_size <= 0) AS unknown_size_count,
		(SELECT LEAST(COALESCE(SUM(bytes), 0), 9223372036854775807)::bigint FROM storage_quota_reservations WHERE user_id = ?) AS reserved_bytes
		FROM assets WHERE user_id = ? AND public_url = '' AND source <> ?`, entitlement.UserID, entitlement.UserID, model.AssetSourceOfficial).Scan(&result).Error
	if err != nil {
		return model.StorageQuotaSnapshot{}, err
	}
	limit, source, expires := storageAllowance(policy, entitlement, now)
	result.PolicyID, result.Source, result.LimitBytes = policy.ID, source, limit
	result.GrantExpiresAt, result.Enforced = expires, r.enforce && result.UnknownSizeCount == 0
	result.CheckedAt = now
	if limit != nil {
		available := max(0, max(0, *limit-result.UsedBytes)-result.ReservedBytes)
		result.AvailableBytes = &available
	}
	return result, nil
}

// Snapshot 读取同一时点的额度和用量。
func (r *StorageQuotaRepository) Snapshot(ctx context.Context, userID uint64) (result model.StorageQuotaSnapshot, err error) {
	err = r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		now, err := storageQuotaNow(tx)
		if err != nil {
			return err
		}
		policy, err := activeStoragePolicy(tx, now)
		if err != nil {
			return err
		}
		result, err = r.snapshot(tx, userID, policy, now)
		if err != nil {
			return err
		}
		return accountStorageBreakdown(tx, userID, &result.StorageUsage)
	}, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	return result, err
}
