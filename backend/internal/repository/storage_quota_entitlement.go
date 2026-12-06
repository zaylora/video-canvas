package repository

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"video-canvas/internal/model"
)

// ErrStorageQuotaForbidden 表示操作者没有配额管理权限。
var ErrStorageQuotaForbidden = errors.New("storage quota access denied")

// AccountAsAdmin 在同一个快照内复核管理员权限并读取配置、策略和用量。
func (r *StorageQuotaRepository) AccountAsAdmin(ctx context.Context, actor, userID uint64) (result model.StorageQuotaAccount, err error) {
	err = r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := checkStorageQuotaAccess(tx, actor); err != nil {
			return err
		}
		if err := translate(tx.Select("id").First(&model.User{}, userID).Error); err != nil {
			return err
		}
		now, err := storageQuotaNow(tx)
		if err != nil {
			return err
		}
		policy, err := activeStoragePolicy(tx, now)
		if err != nil {
			return err
		}
		result.Entitlement, err = readStorageEntitlement(tx, userID)
		if err != nil {
			return err
		}
		result.Quota, err = r.snapshotForEntitlement(tx, result.Entitlement, policy, now)
		if err != nil {
			return err
		}
		return accountStorageBreakdown(tx, userID, &result.Quota.StorageUsage)
	}, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	return result, err
}

// SetEntitlement 更新用户配额配置并留下审计记录。
func (r *StorageQuotaRepository) SetEntitlement(ctx context.Context, actor uint64, next model.StorageQuotaEntitlement, reason string) (model.StorageQuotaEntitlement, error) {
	return r.setEntitlement(ctx, actor, model.StorageQuotaAccountRequest{StorageQuotaEntitlement: next, Reason: reason}, false)
}

// SetEntitlementAsAdmin 在写事务内复核管理员权限后更新配额。
func (r *StorageQuotaRepository) SetEntitlementAsAdmin(ctx context.Context, actor uint64, request model.StorageQuotaAccountRequest) (model.StorageQuotaEntitlement, error) {
	return r.setEntitlement(ctx, actor, request, true)
}

func (r *StorageQuotaRepository) setEntitlement(ctx context.Context, actor uint64, request model.StorageQuotaAccountRequest, verifyRole bool) (model.StorageQuotaEntitlement, error) {
	next, reason := request.StorageQuotaEntitlement, request.Reason
	if !validStorageQuotaReason(reason) || next.UserID == 0 || (next.OverrideBytes != nil && *next.OverrideBytes < 0) ||
		next.GrantBytes < 0 || (next.GrantBytes > 0) != (next.GrantExpiresAt != nil) {
		return next, ErrStorageQuotaInvalid
	}
	err := storagePolicyWrite(r.db.WithContext(ctx), func(tx *gorm.DB, active model.StorageQuotaPolicy, now time.Time) error {
		if err := lockStorageAccount(tx, next.UserID); err != nil {
			return err
		}
		if verifyRole {
			if err := checkStorageQuotaAccess(tx, actor); err != nil {
				return err
			}
		}
		if request.ExpectedPolicyID != nil && *request.ExpectedPolicyID != active.ID {
			return ErrRevisionConflict
		}
		current, err := readStorageEntitlement(tx, next.UserID)
		if err != nil {
			return err
		}
		if err := validateStorageEntitlement(active, current, next, now); err != nil {
			return err
		}
		next.Revision++
		if err := tx.Clauses(clause.OnConflict{UpdateAll: true}).Create(&next).Error; err != nil {
			return err
		}
		return recordStorageAudit(tx, actor, &next.UserID, "entitlement", reason, current, next)
	})
	return next, err
}

func validateStorageEntitlement(active model.StorageQuotaPolicy, current, next model.StorageQuotaEntitlement, now time.Time) error {
	if next.Revision != current.Revision {
		return ErrRevisionConflict
	}
	if next.PlanKey != "" && next.PlanKey != current.PlanKey {
		if plan, exists := active.Plans[next.PlanKey]; !exists || plan.Archived {
			return ErrStorageQuotaInvalid
		}
	}
	if next.GrantExpiresAt != nil && !next.GrantExpiresAt.After(now) {
		if current.GrantExpiresAt == nil || !next.GrantExpiresAt.Equal(*current.GrantExpiresAt) || next.GrantBytes != current.GrantBytes {
			return ErrStorageQuotaInvalid
		}
	}
	return nil
}

// CanManageAccount 检查操作者是否为启用的管理员或超级管理员。
func (r *StorageQuotaRepository) CanManageAccount(ctx context.Context, actor uint64) (bool, error) {
	return canManageStorageAccount(r.db.WithContext(ctx), actor)
}

func checkStorageQuotaAccess(tx *gorm.DB, actor uint64) error {
	permitted, err := canManageStorageAccount(tx, actor)
	if err == nil && !permitted {
		return ErrStorageQuotaForbidden
	}
	return err
}

func canManageStorageAccount(tx *gorm.DB, actor uint64) (bool, error) {
	var permitted bool
	err := tx.Raw("SELECT "+adminStorageAccess, actor, model.UserStatusActive, model.RoleSuperAdmin, model.RoleAdmin).Scan(&permitted).Error
	return permitted, err
}

// Audit 查询逆序分页的配额操作记录。
func (r *StorageQuotaRepository) Audit(ctx context.Context, userID *uint64, beforeID uint64, action string) ([]model.StorageQuotaAudit, error) {
	rows := make([]model.StorageQuotaAudit, 0)
	query := r.db.WithContext(ctx).Order("id DESC").Limit(50)
	if userID != nil {
		query = query.Where("target_user_id = ?", *userID)
	}
	if beforeID > 0 {
		query = query.Where("id < ?", beforeID)
	}
	if action != "" {
		query = query.Where("action = ?", action)
	}
	err := query.Find(&rows).Error
	return rows, err
}
