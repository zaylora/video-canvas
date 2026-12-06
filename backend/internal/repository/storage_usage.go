package repository

import (
	"context"
	"math"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"video-canvas/internal/model"
)

func assetUsageBy(db *gorm.DB, column string, ids []uint64) (map[uint64]model.StorageUsage, error) {
	usage := make(map[uint64]model.StorageUsage, len(ids))
	if len(ids) == 0 {
		return usage, nil
	}
	var rows []storageUsageRow
	err := db.Model(&model.Asset{}).
		Select(column+` AS id, CASE
			WHEN public_url <> '' THEN 'external'
			WHEN kind IN ('image', 'video', 'audio') THEN kind
			WHEN kind IN ('text', 'document') THEN 'text'
			ELSE 'other' END AS category,
			LEAST(COALESCE(SUM(byte_size) FILTER (WHERE byte_size > 0), 0), 9223372036854775807)::bigint AS used_bytes,
			COUNT(*) AS asset_count,
			COUNT(*) FILTER (WHERE byte_size <= 0) AS unknown_size_count`).
		Where(clause.IN{Column: clause.Column{Name: column}, Values: storageUsageIDs(ids)}).
		Where("public_url <> '' OR (public_url = '' AND source <> ?)", model.AssetSourceOfficial).
		Group(column + ", category").Order("category").Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	for _, id := range ids {
		usage[id] = model.StorageUsage{Breakdown: &model.StorageUsageBreakdown{Categories: []model.StorageUsageCategory{}}}
	}
	for _, row := range rows {
		usage[row.ID] = addStorageUsageRow(usage[row.ID], row)
	}
	return usage, nil
}

type storageUsageRow struct {
	ID                 uint64
	Category           string
	model.StorageUsage `gorm:"embedded"`
}

func addStorageUsageRow(usage model.StorageUsage, row storageUsageRow) model.StorageUsage {
	if row.Category == "external" {
		usage.Breakdown.ExternalReferenceCount = row.AssetCount
		return usage
	}
	usage.UsedBytes += min(math.MaxInt64-usage.UsedBytes, row.UsedBytes)
	usage.AssetCount += row.AssetCount
	usage.UnknownSizeCount += row.UnknownSizeCount
	usage.Breakdown.Categories = append(usage.Breakdown.Categories, model.StorageUsageCategory{
		Kind: row.Category, UsedBytes: row.UsedBytes, AssetCount: row.AssetCount, UnknownSizeCount: row.UnknownSizeCount,
	})
	return usage
}

func accountStorageBreakdown(db *gorm.DB, userID uint64, usage *model.StorageUsage) error {
	byUser, err := assetUsageBy(db, "user_id", []uint64{userID})
	if err == nil {
		usage.Breakdown = byUser[userID].Breakdown
	}
	return err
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
