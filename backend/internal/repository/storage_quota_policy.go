package repository

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"video-canvas/internal/model"
)

func storagePolicyWrite(tx *gorm.DB, fn func(*gorm.DB, model.StorageQuotaPolicy, time.Time) error) error {
	return tx.Transaction(func(tx *gorm.DB) error {
		var initial model.StorageQuotaPolicy
		if err := tx.Select("id").Clauses(clause.Locking{Strength: "UPDATE"}).First(&initial, 1).Error; err != nil {
			return err
		}
		now, err := storageQuotaNow(tx)
		if err != nil {
			return err
		}
		active, err := activeStoragePolicy(tx, now)
		if err != nil {
			return err
		}
		return fn(tx, active, now)
	})
}

func optionalStoragePolicy(query *gorm.DB) (*model.StorageQuotaPolicy, error) {
	var policy model.StorageQuotaPolicy
	err := query.First(&policy).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	return &policy, err
}

func pendingStoragePolicy(tx *gorm.DB, now time.Time) (*model.StorageQuotaPolicy, error) {
	return optionalStoragePolicy(tx.Where("state = 'published' AND effective_at > ?", now))
}

// Policies 查询活动、草稿、待生效和近期历史策略。
func (r *StorageQuotaRepository) Policies(ctx context.Context) (result model.StorageQuotaPolicies, err error) {
	err = r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		now, err := storageQuotaNow(tx)
		if err != nil {
			return err
		}
		if result.Active, err = activeStoragePolicy(tx, now); err != nil {
			return err
		}
		if result.Draft, err = optionalStoragePolicy(tx.Where("state = 'draft'")); err != nil {
			return err
		}
		if result.Pending, err = pendingStoragePolicy(tx, now); err != nil {
			return err
		}
		return tx.Where("state <> 'draft'").Order("id DESC").Limit(100).Find(&result.History).Error
	}, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	return result, err
}

// PolicyHistory 按版本倒序分页查询非草稿策略。
func (r *StorageQuotaRepository) PolicyHistory(ctx context.Context, beforeID uint64) ([]model.StorageQuotaPolicy, error) {
	rows := make([]model.StorageQuotaPolicy, 0, 20)
	query := r.db.WithContext(ctx).Where("state <> ?", "draft").Order("id DESC").Limit(20)
	if beforeID > 0 {
		query = query.Where("id < ?", beforeID)
	}
	err := query.Find(&rows).Error
	return rows, err
}

func validStorageQuotaReason(reason string) bool {
	return strings.TrimSpace(reason) != "" && len(reason) <= 1024
}

func validateStoragePlans(defaultBytes *int64, plans map[string]model.StorageQuotaPlan, reason string) error {
	if (defaultBytes != nil && *defaultBytes < 0) || len(plans) > 100 || !validStorageQuotaReason(reason) {
		return ErrStorageQuotaInvalid
	}
	for key, plan := range plans {
		if len(key) == 0 || len(key) > 64 || len(plan.Name) > 128 || strings.TrimSpace(plan.Name) == "" || plan.Bytes < 0 {
			return ErrStorageQuotaInvalid
		}
		if strings.ContainsFunc(key, func(char rune) bool {
			digit := char >= '0' && char <= '9'
			lowercase := char >= 'a' && char <= 'z'
			return !digit && !lowercase && char != '_' && char != '-'
		}) {
			return ErrStorageQuotaInvalid
		}
	}
	return nil
}

// SaveDraft 按活动版本和草稿修订保存策略草稿。
func (r *StorageQuotaRepository) SaveDraft(ctx context.Context, actor, draftID, baseID uint64, defaultBytes *int64, plans map[string]model.StorageQuotaPlan, reason string) (model.StorageQuotaPolicy, error) {
	if err := validateStoragePlans(defaultBytes, plans, reason); err != nil {
		return model.StorageQuotaPolicy{}, err
	}
	if plans == nil {
		plans = map[string]model.StorageQuotaPlan{}
	}
	draft := model.StorageQuotaPolicy{State: "draft", BaseID: baseID, DefaultBytes: defaultBytes, Plans: plans, ActorID: actor, Reason: reason}
	err := storagePolicyWrite(r.db.WithContext(ctx), func(tx *gorm.DB, active model.StorageQuotaPolicy, _ time.Time) error {
		if active.ID != baseID {
			return ErrRevisionConflict
		}
		previous, err := optionalStoragePolicy(tx.Where("state = 'draft'"))
		if err != nil {
			return err
		}
		return replaceStorageDraft(tx, active, previous, draftID, &draft)
	})
	return draft, err
}

func replaceStorageDraft(tx *gorm.DB, active model.StorageQuotaPolicy, previous *model.StorageQuotaPolicy, draftID uint64, draft *model.StorageQuotaPolicy) error {
	if previous == nil && draftID != 0 || previous != nil && previous.ID != draftID {
		return ErrRevisionConflict
	}
	for key, plan := range active.Plans {
		if _, provided := draft.Plans[key]; !provided {
			plan.Archived = true
			draft.Plans[key] = plan
		}
	}
	if len(draft.Plans) > 100 {
		return ErrStorageQuotaInvalid
	}
	if previous != nil {
		if err := tx.Delete(previous).Error; err != nil {
			return err
		}
	}
	if err := tx.Create(draft).Error; err != nil {
		return err
	}
	return recordStorageAudit(tx, draft.ActorID, nil, "draft", draft.Reason, previous, draft)
}

func recordStorageAudit(tx *gorm.DB, actor uint64, userID *uint64, action, reason string, before, after any) error {
	beforeJSON, err := json.Marshal(before)
	if err != nil {
		return err
	}
	afterJSON, err := json.Marshal(after)
	if err != nil {
		return err
	}
	return tx.Exec(`INSERT INTO storage_quota_audit (actor_id, target_user_id, action, reason, before_value, after_value)
		VALUES (?, ?, ?, ?, ?::jsonb, ?::jsonb)`, actor, userID, action, reason, string(beforeJSON), string(afterJSON)).Error
}
