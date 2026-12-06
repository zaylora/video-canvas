package repository

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strconv"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"video-canvas/internal/model"
)

// LatestStorageSwitch 返回最近一次已提交的切换，没有记录时版本为零。
func (r *StorageConfigRepository) LatestStorageSwitch(ctx context.Context) (*model.StorageSwitch, error) {
	return latestStorageSwitch(r.db.WithContext(ctx))
}

// StorageSwitchState 在同一个数据库快照读取桶列表及切换版本。
func (r *StorageConfigRepository) StorageSwitchState(ctx context.Context) ([]model.StorageConfig, *model.StorageSwitch, error) {
	var rows []model.StorageConfig
	var latest *model.StorageSwitch
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Order("id ASC").Find(&rows).Error; err != nil {
			return err
		}
		var err error
		latest, err = latestStorageSwitch(tx)
		return err
	}, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	return rows, latest, err
}

func latestStorageSwitch(db *gorm.DB) (*model.StorageSwitch, error) {
	var row model.StorageSwitch
	err := db.Where("revision > 0").Order("revision DESC").Take(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return &row, nil
	}
	return &row, err
}

// SaveStoragePreview 保存待提交的预检结果及其有效期。
func (r *StorageConfigRepository) SaveStoragePreview(ctx context.Context, preview *model.StorageSwitch) error {
	return r.db.WithContext(ctx).Create(preview).Error
}

// CommitStorageSwitch 幂等提交切换，并在同一事务写入审计。
func (r *StorageConfigRepository) CommitStorageSwitch(ctx context.Context, actor uint64, token string) (*model.StorageSwitch, error) {
	var preview model.StorageSwitch
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lockStorageSwitch(tx); err != nil {
			return err
		}
		if err := tx.Where("token = ? AND actor_id = ?", token, actor).Take(&preview).Error; err != nil {
			return translate(err)
		}
		if preview.CommittedAt != nil {
			return nil
		}
		return commitStoragePreview(tx, &preview)
	})
	return &preview, err
}

func commitStoragePreview(tx *gorm.DB, preview *model.StorageSwitch) error {
	now, err := storageQuotaNow(tx)
	if err != nil {
		return err
	}
	latest, err := latestStorageSwitch(tx)
	if err != nil {
		return err
	}
	if !now.Before(preview.ExpiresAt) || latest.Revision != preview.ObservedRevision {
		return ErrRevisionConflict
	}
	var source model.StorageConfig
	if err := tx.Where("is_default").Take(&source).Error; err != nil {
		return translate(err)
	}
	if source.ID != preview.SourceID {
		return ErrRevisionConflict
	}
	var target model.StorageConfig
	err = tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("retired_at IS NULL AND version = ?", preview.TargetVersion).Take(&target, preview.TargetID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return ErrRevisionConflict
	}
	if err != nil {
		return err
	}
	if err := verifyStoragePreviewHealth(tx, preview); err != nil {
		return err
	}
	if err := setDefaultStorage(tx, target.ID); err != nil {
		return err
	}
	preview.Revision, preview.CommittedAt = latest.Revision+1, &now
	if err := tx.Model(preview).Updates(map[string]any{"revision": preview.Revision, "committed_at": now}).Error; err != nil {
		return err
	}
	return storageOpsAudit(tx, preview.ActorID, target.ID, model.AuditStorageDefault, map[string]any{
		"previous_id": source.ID, "revision": preview.Revision, "kind": preview.Kind,
	})
}

func verifyStoragePreviewHealth(tx *gorm.DB, preview *model.StorageSwitch) error {
	var health model.StorageHealthCheck
	err := tx.Clauses(clause.Locking{Strength: "SHARE"}).Where("storage_id = ? AND version = ? AND checked_at >= ?",
		preview.TargetID, preview.TargetVersion, preview.CheckedAt).Take(&health).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return ErrRevisionConflict
	}
	if err != nil {
		return err
	}
	var result struct {
		OK bool `json:"ok"`
	}
	if err := json.Unmarshal(health.Result, &result); err != nil || !result.OK {
		return ErrRevisionConflict
	}
	return nil
}

func storageOpsAudit(tx *gorm.DB, actor, id uint64, action string, detail map[string]any) error {
	raw, err := json.Marshal(detail)
	if err != nil {
		return err
	}
	return tx.Create(&model.AIAuditLog{
		ActorID: actor, Action: action, TargetType: model.AuditTargetStorage, TargetKey: strconv.FormatUint(id, 10), DetailJSON: raw,
	}).Error
}
