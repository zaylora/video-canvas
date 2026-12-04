package repository_test

import (
	"context"
	"testing"

	"gorm.io/gorm"

	"video-canvas/internal/model"
	. "video-canvas/internal/repository"
)

func insertUsageAsset(t *testing.T, db *gorm.DB, asset model.Asset) {
	t.Helper()
	if err := db.Create(&asset).Error; err != nil {
		t.Fatal(err)
	}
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
		if err != nil || got != (model.StorageUsage{UsedBytes: 100, AssetCount: 4, UnknownSizeCount: 2}) {
			t.Fatalf("用户用量读取 %d: %+v, %v", attempt, got, err)
		}
	}
	byBucket, err := NewStorageConfigRepository(db).AssetUsages(ctx, []uint64{1, 2, 3})
	if err != nil || byBucket[1] != (model.StorageUsage{UsedBytes: 40, AssetCount: 1}) ||
		byBucket[2] != (model.StorageUsage{UsedBytes: 70, AssetCount: 4, UnknownSizeCount: 2}) || byBucket[3] != (model.StorageUsage{}) {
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
	if err != nil || before != (model.StorageUsage{UsedBytes: 40, AssetCount: 1}) {
		t.Fatalf("提交前: %+v, %v", before, err)
	}
	if err := writer.Commit().Error; err != nil {
		t.Fatal(err)
	}
	after, err := users.StorageUsage(ctx, 17)
	if err != nil || after != (model.StorageUsage{UsedBytes: 100, AssetCount: 2}) {
		t.Fatalf("提交后: %+v, %v", after, err)
	}
}
