package repository

import (
	"context"
	"database/sql"

	"gorm.io/gorm"

	"video-canvas/internal/model"
)

// PersonalInventory returns the current account's registered, positive-size assets.
func (r *StorageQuotaRepository) PersonalInventory(ctx context.Context, userID uint64, filter model.StorageInventoryFilter) ([]model.StorageInventoryItem, error) {
	return storageInventory(r.db.WithContext(ctx), userID, filter, true)
}

// AccountInventory returns the largest registered assets with private metadata omitted.
func (r *StorageQuotaRepository) AccountInventory(ctx context.Context, actorID, userID uint64) (items []model.StorageInventoryItem, err error) {
	err = r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := checkStorageQuotaAccess(tx, actorID); err != nil {
			return err
		}
		if err := translate(tx.Select("id").First(&model.User{}, userID).Error); err != nil {
			return err
		}
		items, err = storageInventory(tx, userID, model.StorageInventoryFilter{}, false)
		return err
	}, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	return items, err
}

func storageInventory(db *gorm.DB, userID uint64, filter model.StorageInventoryFilter, personal bool) ([]model.StorageInventoryItem, error) {
	query := db.Model(&model.Asset{}).Where("user_id = ? AND public_url = '' AND source <> ? AND byte_size > 0", userID, model.AssetSourceOfficial)
	columns := "byte_size, kind, source, created_at"
	if personal {
		columns += ", id, file_name"
	}
	if filter.Kind != "" {
		query = query.Where("kind = ?", filter.Kind)
	}
	if filter.Source != "" {
		query = query.Where("source = ?", filter.Source)
	}
	if filter.MinBytes > 0 {
		query = query.Where("byte_size >= ?", filter.MinBytes)
	}
	if filter.BeforeID > 0 {
		query = query.Where("(byte_size, id) < (?, ?)", filter.BeforeBytes, filter.BeforeID)
	}
	items := make([]model.StorageInventoryItem, 0)
	return items, query.Select(columns).Order("byte_size DESC, id DESC").Limit(30).Scan(&items).Error
}

const accountMaterialPageSize = 20

const accountMaterialKind = `CASE
	WHEN a.kind IN ('image','video','audio') THEN a.kind
	WHEN a.kind IN ('text','document') THEN 'text' ELSE 'other' END`

const accountMaterialState = `CASE
	WHEN i.state='deleting' AND i.last_error <> '' THEN 'failed'
	WHEN i.state IN ('trashed','deleting') THEN i.state
	WHEN reason='candidate' THEN 'eligible' ELSE 'protected' END`

// AccountMaterials 在同一个快照内复核管理权限并查询账号素材。
func (r *StorageQuotaRepository) AccountMaterials(ctx context.Context, actorID, userID uint64, filter model.AccountStorageMaterialFilter) (page model.AccountStorageMaterialPage, err error) {
	err = r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := checkStorageQuotaAccess(tx, actorID); err != nil {
			return err
		}
		if err := translate(tx.Select("id").First(&model.User{}, userID).Error); err != nil {
			return err
		}
		rows, err := accountMaterialRows(tx, userID, filter)
		page = model.AccountStorageMaterialPage{Items: rows}
		if len(rows) > accountMaterialPageSize {
			page.Items = rows[:accountMaterialPageSize]
			page.HasMore = true
		}
		return err
	}, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	return page, err
}

func accountMaterialRows(db *gorm.DB, userID uint64, filter model.AccountStorageMaterialFilter) ([]model.AccountStorageMaterial, error) {
	const verifiedRows = `SELECT a.id AS asset_id, COALESCE(cfg.name,'') AS storage_name,
		a.byte_size, ` + accountMaterialKind + ` AS kind, a.source, a.created_at,
		` + accountMaterialState + ` AS state, eligibility.reason
		FROM assets a
		LEFT JOIN storage_configs cfg ON cfg.id=a.storage_id
		LEFT JOIN storage_lifecycle_items i ON i.asset_id=a.id AND i.user_id=a.user_id
		CROSS JOIN LATERAL (SELECT ` + cleanupReason + ` AS reason) eligibility
		WHERE a.user_id=? AND a.public_url='' AND a.source<>'official'
		AND COALESCE(i.state,'active') <> 'deleted'`
	scope := db.Table("(?) AS materials", db.Raw(verifiedRows, userID))
	if filter.Kind != "" {
		scope = scope.Where("kind = ?", filter.Kind)
	}
	if filter.Source != "" {
		scope = scope.Where("source = ?", filter.Source)
	}
	if filter.State != "" {
		scope = scope.Where("state = ?", filter.State)
	}
	if filter.MinBytes > 0 {
		scope = scope.Where("byte_size >= ?", filter.MinBytes)
	}
	if filter.BeforeID > 0 {
		scope = scope.Where("(byte_size, asset_id) < (?, ?)", filter.BeforeBytes, filter.BeforeID)
	}
	items := make([]model.AccountStorageMaterial, 0)
	return items, scope.Order("byte_size DESC, asset_id DESC").Limit(accountMaterialPageSize + 1).Scan(&items).Error
}
