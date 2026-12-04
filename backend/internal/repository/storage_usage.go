package repository

import (
	"context"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"video-canvas/internal/model"
)

func assetUsageBy(db *gorm.DB, column string, ids []uint64) (map[uint64]model.StorageUsage, error) {
	usage := make(map[uint64]model.StorageUsage, len(ids))
	if len(ids) == 0 {
		return usage, nil
	}
	var rows []struct {
		ID                 uint64
		model.StorageUsage `gorm:"embedded"`
	}
	err := db.Model(&model.Asset{}).
		Select(column+` AS id,
			COALESCE(SUM(byte_size) FILTER (WHERE byte_size > 0), 0) AS used_bytes,
			COUNT(*) AS asset_count,
			COUNT(*) FILTER (WHERE byte_size <= 0) AS unknown_size_count`).
		Where(clause.IN{Column: clause.Column{Name: column}, Values: storageUsageIDs(ids)}).
		Where("public_url = '' AND source <> ?", model.AssetSourceOfficial).
		Group(column).Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		usage[row.ID] = row.StorageUsage
	}
	return usage, nil
}

func storageUsageIDs(ids []uint64) []any {
	values := make([]any, len(ids))
	for index, id := range ids {
		values[index] = id
	}
	return values
}

// StorageUsage 查询一个账号在各套存储上登记的素材用量。
func (r *UserRepository) StorageUsage(ctx context.Context, userID uint64) (model.StorageUsage, error) {
	usage, err := assetUsageBy(r.db.WithContext(ctx), "user_id", []uint64{userID})
	return usage[userID], err
}

// AssetUsages 批量查询各套存储的登记素材用量。
func (r *StorageConfigRepository) AssetUsages(ctx context.Context, ids []uint64) (map[uint64]model.StorageUsage, error) {
	return assetUsageBy(r.db.WithContext(ctx), "storage_id", ids)
}
