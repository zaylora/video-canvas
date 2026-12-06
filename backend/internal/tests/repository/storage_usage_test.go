package repository_test

import (
	"context"
	"encoding/json"
	"testing"

	"gorm.io/gorm"

	"video-canvas/internal/model"
	. "video-canvas/internal/repository"
)

func TestStorageUsageBreakdown(t *testing.T) {
	db := isolatedDB(t, storageModels()...)
	for _, asset := range []model.Asset{
		{UserID: 17, StorageID: 1, StorageKey: "image", Kind: "image", ByteSize: 50},
		{UserID: 17, StorageID: 1, StorageKey: "text", Kind: "text"},
		{UserID: 17, StorageID: 1, StorageKey: "document", Kind: "document", ByteSize: 12},
		{UserID: 23, StorageID: 1, StorageKey: "archive", Kind: "archive", ByteSize: 10},
		{UserID: 0, StorageID: 1, StorageKey: "official", Kind: "audio", Source: model.AssetSourceOfficial, PublicURL: "https://example.test/audio", ByteSize: 300},
	} {
		insertUsageAsset(t, db, asset)
	}
	ctx := context.Background()
	account, err := NewUserRepository(db).StorageUsage(ctx, 17)
	if err != nil {
		t.Fatal(err)
	}
	buckets, err := NewStorageConfigRepository(db).AssetUsages(ctx, []uint64{1, 2})
	if err != nil {
		t.Fatal(err)
	}
	assertUsageBreakdown(t, account, `{"categories":[{"kind":"image","used_bytes":"50","asset_count":1,"unknown_size_count":0},{"kind":"text","used_bytes":"12","asset_count":2,"unknown_size_count":1}],"external_reference_count":0}`)
	assertUsageBreakdown(t, buckets[1], `{"categories":[{"kind":"image","used_bytes":"50","asset_count":1,"unknown_size_count":0},{"kind":"other","used_bytes":"10","asset_count":1,"unknown_size_count":0},{"kind":"text","used_bytes":"12","asset_count":2,"unknown_size_count":1}],"external_reference_count":1}`)
	assertUsageBreakdown(t, buckets[2], `{"categories":[],"external_reference_count":0}`)
}

func assertUsageBreakdown(t *testing.T, usage model.StorageUsage, want string) {
	t.Helper()
	data, err := json.Marshal(usage)
	if err != nil {
		t.Fatal(err)
	}
	var view struct{ Breakdown json.RawMessage }
	if err := json.Unmarshal(data, &view); err != nil || string(view.Breakdown) != want {
		t.Fatalf("分类统计 = %s, 想要 %s, 错误 %v", view.Breakdown, want, err)
	}
}

func insertUsageAsset(t *testing.T, db *gorm.DB, asset model.Asset) {
	t.Helper()
	if err := db.Create(&asset).Error; err != nil {
		t.Fatal(err)
	}
}

func usageTotals(usage model.StorageUsage) model.StorageUsage {
	usage.Breakdown = nil
	return usage
}

func TestStorageUsageCountsRegisteredAssets(t *testing.T) {
	db := isolatedDB(t, storageModels()...)
	ctx := context.Background()
	for _, asset := range []model.Asset{
		{UserID: 17, StorageID: 1, StorageKey: "historical", ByteSize: 40},
		{UserID: 17, StorageID: 2, StorageKey: "new-bucket", ByteSize: 60},
		{UserID: 17, StorageID: 2, StorageKey: "unknown"},
		{UserID: 17, StorageID: 2, StorageKey: "invalid", ByteSize: -1},
		{UserID: 17, StorageID: 2, StorageKey: "external", ByteSize: 999, PublicURL: "https://example.test/object"},
		{UserID: 0, StorageID: 2, StorageKey: "official", ByteSize: 999, Source: model.AssetSourceOfficial},
		{UserID: 23, StorageID: 2, StorageKey: "other-user", ByteSize: 10},
	} {
		insertUsageAsset(t, db, asset)
	}
	if err := db.Create(&model.AssetUploadIntent{UserID: 17, StorageID: 2, StorageKey: "pending", DeclaredSize: 999}).Error; err != nil {
		t.Fatal(err)
	}
	users := NewUserRepository(db)
	for attempt := 0; attempt < 2; attempt++ {
		got, err := users.StorageUsage(ctx, 17)
		if err != nil || usageTotals(got) != (model.StorageUsage{UsedBytes: 100, AssetCount: 4, UnknownSizeCount: 2}) {
			t.Fatalf("用户用量读取 %d: %+v, %v", attempt, got, err)
		}
	}
	byBucket, err := NewStorageConfigRepository(db).AssetUsages(ctx, []uint64{1, 2, 3})
	if err != nil || usageTotals(byBucket[1]) != (model.StorageUsage{UsedBytes: 40, AssetCount: 1}) ||
		usageTotals(byBucket[2]) != (model.StorageUsage{UsedBytes: 70, AssetCount: 4, UnknownSizeCount: 2}) || usageTotals(byBucket[3]) != (model.StorageUsage{}) {
		t.Fatalf("按桶用量: %+v, %v", byBucket, err)
	}
}

func TestStorageUsageReflectsConcurrentCommit(t *testing.T) {
	db := isolatedDB(t, storageModels()...)
	ctx := context.Background()
	insertUsageAsset(t, db, model.Asset{UserID: 17, StorageID: 1, StorageKey: "existing", ByteSize: 40})
	writer := db.Begin()
	t.Cleanup(func() { _ = writer.Rollback().Error })
	insertUsageAsset(t, writer, model.Asset{UserID: 17, StorageID: 2, StorageKey: "in-flight", ByteSize: 60})
	users := NewUserRepository(db)
	before, err := users.StorageUsage(ctx, 17)
	if err != nil || usageTotals(before) != (model.StorageUsage{UsedBytes: 40, AssetCount: 1}) {
		t.Fatalf("提交前: %+v, %v", before, err)
	}
	if err := writer.Commit().Error; err != nil {
		t.Fatal(err)
	}
	after, err := users.StorageUsage(ctx, 17)
	if err != nil || usageTotals(after) != (model.StorageUsage{UsedBytes: 100, AssetCount: 2}) {
		t.Fatalf("提交后: %+v, %v", after, err)
	}
}
