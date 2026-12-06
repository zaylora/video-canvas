package repository_test

import (
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"gorm.io/datatypes"
	"gorm.io/gorm"

	"video-canvas/internal/config"
	"video-canvas/internal/model"
	"video-canvas/internal/repository"
	"video-canvas/internal/service"
	"video-canvas/internal/storage"
)

func TestStorageLifecycleReferenceProjection(t *testing.T) {
	db := storageQuotaDB(t)
	asset := model.Asset{UserID: 17, StorageID: 1, StorageKey: "generated/17/example.mp4", ByteSize: 80, Kind: "video", Source: "generated"}
	if err := db.Create(&asset).Error; err != nil {
		t.Fatal(err)
	}
	canvas := model.CanvasProject{UserID: 23, Title: "shared canvas", PayloadJSON: []byte(fmt.Sprintf(`{"nodes":[{"data":{"outputs":[{"assetId":"%d"}]}}]}`, asset.ID))}
	if err := db.Create(&canvas).Error; err != nil {
		t.Fatal(err)
	}
	var count int64
	if err := db.Raw("SELECT count(*) FROM storage_lifecycle_refs WHERE ref = ?", fmt.Sprintf("id:%d", asset.ID)).Scan(&count).Error; err != nil || count != 1 {
		t.Fatalf("expected one cross-owner reference, got %d: %v", count, err)
	}
}

func TestStorageLifecyclePreviewUsesRestoredRetentionDeadline(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	repo, asset := startLifecycleFixture(t, db)
	setLifecycleDue(t, db, asset.ID, "expires_at")
	if err := repo.AdvanceDue(ctx); err != nil {
		t.Fatal(err)
	}
	if err := repo.Transition(ctx, 17, 17, asset.ID, 0, "restore"); err != nil {
		t.Fatal(err)
	}
	items, err := repo.Items(ctx, 17, 0, "", 100)
	if err != nil || len(items) != 1 {
		t.Fatalf("restored item: %+v, %v", items, err)
	}
	preview, err := repo.Preview(ctx, 0, 17, asset.StorageID, "retention", 100)
	want := items[0].UpdatedAt.Add(14 * 24 * time.Hour)
	if err != nil || len(preview) != 1 || preview[0].ExpiresAt == nil || !preview[0].ExpiresAt.Equal(want) {
		t.Fatalf("expected expiry %v from restoration: %+v, %v", want, preview, err)
	}
}

func TestStorageLifecycleRecyclesAndSettlesOnce(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	repo, asset := startLifecycleFixture(t, db)
	assertLifecycleState(t, repo, asset.ID, "notified")
	var notifications int64
	if err := repo.NotifyDue(ctx); err != nil {
		t.Fatal(err)
	}
	if err := db.Raw(`SELECT count(*) FROM storage_lifecycle_events WHERE asset_id=? AND action='notified'`, asset.ID).Scan(&notifications).Error; err != nil || notifications != 1 {
		t.Fatalf("notifications=%d, err=%v", notifications, err)
	}
	setLifecycleDue(t, db, asset.ID, "expires_at")
	if err := repo.AdvanceDue(ctx); err != nil {
		t.Fatal(err)
	}
	assertLifecycleState(t, repo, asset.ID, "trashed")
	assertLifecycleUsage(t, db, asset.ByteSize)
	if err := repo.Transition(ctx, 23, 23, asset.ID, 0, "restore"); !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("cross-owner restore: %v", err)
	}
	if err := repo.Transition(ctx, 17, 17, asset.ID, 0, "restore"); err != nil {
		t.Fatal(err)
	}
	assertLifecycleState(t, repo, asset.ID, "restored")
	setLifecycleDue(t, db, asset.ID, "updated_at")
	if err := repo.NotifyDue(ctx); err != nil {
		t.Fatal(err)
	}
	setLifecycleDue(t, db, asset.ID, "expires_at")
	if err := repo.AdvanceDue(ctx); err != nil {
		t.Fatal(err)
	}
	markLifecycleDelete(t, db, repo, asset.ID)
	assertLifecycleUsage(t, db, asset.ByteSize)
	verifyLifecyclePaused(t, repo)
	completeLifecycleDeletion(t, db, repo, asset)
	assertLifecycleState(t, repo, asset.ID, "deleted")
	assertLifecycleUsage(t, db, 0)
}

func TestStorageLifecycleStaleItemsDoNotBlockEligibleWork(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	repo, asset := startLifecycleFixture(t, db)
	policy, err := repo.Policy(ctx)
	if err != nil {
		t.Fatal(err)
	}
	policy.Mode = "automatic"
	if err := repo.SetPolicy(ctx, 17, policy); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`INSERT INTO assets (id,user_id,storage_id,storage_key,byte_size,kind,source,mime_type,created_at)
		SELECT stale_id,17,1,'g17/202610/stale-' || stale_id || '.mp4',8,'video','generated','video/mp4',now()-interval '30 days'
		FROM generate_series(85001,85020) AS stale_id;
		INSERT INTO storage_lifecycle_items (asset_id,user_id,storage_id,storage_key,byte_size,state,policy_revision,expires_at,updated_at)
		SELECT id,user_id,storage_id,storage_key,byte_size,'notified',1,now()-interval '3 days',now()-interval '3 days'
		FROM assets WHERE id BETWEEN 85001 AND 85020`).Error; err != nil {
		t.Fatal(err)
	}
	setLifecycleDue(t, db, asset.ID, "expires_at")
	if err := repo.AdvanceDue(ctx); err != nil {
		t.Fatal(err)
	}
	assertLifecycleItemState(t, db, asset.ID, "trashed")
	assertLifecycleItemState(t, db, 85001, "notified")
	if err := db.Exec(`UPDATE storage_lifecycle_items SET state='trashed', purge_at=now()-interval '3 days', updated_at=now()-interval '10 days'
		WHERE asset_id BETWEEN 85001 AND 85020`).Error; err != nil {
		t.Fatal(err)
	}
	setLifecycleDue(t, db, asset.ID, "purge_at")
	setLifecycleDue(t, db, asset.ID, "updated_at")
	if err := repo.AdvanceDue(ctx); err != nil {
		t.Fatal(err)
	}
	assertLifecycleItemState(t, db, asset.ID, "deleting")
	assertLifecycleItemState(t, db, 85001, "trashed")
}

func assertLifecycleItemState(t *testing.T, db *gorm.DB, assetID uint64, state string) {
	t.Helper()
	var item model.StorageLifecycleItem
	if err := db.First(&item, "asset_id = ?", assetID).Error; err != nil || item.State != state {
		t.Fatalf("asset %d: want %s, got %s: %v", assetID, state, item.State, err)
	}
}

func TestStorageLifecycleShowsEffectivePurgeDeadlineAfterPolicyChange(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	repo, asset := startLifecycleFixture(t, db)
	setLifecycleDue(t, db, asset.ID, "expires_at")
	if err := repo.AdvanceDue(ctx); err != nil {
		t.Fatal(err)
	}
	var trashed model.StorageLifecycleItem
	if err := db.First(&trashed, "asset_id = ?", asset.ID).Error; err != nil {
		t.Fatal(err)
	}
	for _, days := range []int{14, 1} {
		policy, err := repo.Policy(ctx)
		if err != nil {
			t.Fatal(err)
		}
		policy.RecycleDays = days
		if err := repo.SetPolicy(ctx, 17, policy); err != nil {
			t.Fatal(err)
		}
		want := trashed.UpdatedAt.Add(time.Duration(max(days, 7)) * 24 * time.Hour)
		items, err := repo.Items(ctx, 0, 0, "trashed", 10)
		assertLifecyclePurgeDeadline(t, "processing records", items, err, want)
		items, err = repo.Preview(ctx, 0, asset.UserID, asset.StorageID, "trashed", 10)
		assertLifecyclePurgeDeadline(t, "read-only preview", items, err, want)
	}
}

func TestStorageCleanupUsesExtendedPolicyDeadline(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	repo, asset := startLifecycleFixture(t, db)
	setLifecycleDue(t, db, asset.ID, "expires_at")
	if err := repo.AdvanceDue(ctx); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`UPDATE storage_lifecycle_items SET updated_at=now()-interval '192 hours',
		purge_at=now()-interval '24 hours' WHERE asset_id=?`, asset.ID).Error; err != nil {
		t.Fatal(err)
	}
	policy, err := repo.Policy(ctx)
	if err != nil {
		t.Fatal(err)
	}
	policy.RecycleDays = 14
	if err := repo.SetPolicy(ctx, 17, policy); err != nil {
		t.Fatal(err)
	}
	want, err := repo.Items(ctx, asset.UserID, 0, "trashed", 10)
	if err != nil || len(want) != 1 || want[0].PurgeAt == nil || !want[0].PurgeAt.After(time.Now()) {
		t.Fatalf("expected administrative deadline in the future: %+v %v", want, err)
	}
	items, err := repo.CleanupItems(ctx, asset.UserID, model.StorageCleanupFilter{View: "trash"})
	if err != nil || len(items) != 1 || items[0].PurgeAt == nil || !items[0].PurgeAt.Equal(*want[0].PurgeAt) {
		t.Errorf("manage-space deadline must match the administrative deadline: %+v %v", items, err)
	}
	if preview, err := repo.CleanupMediaAsset(ctx, asset.UserID, asset.ID); err != nil || preview.ID != asset.ID {
		t.Errorf("preview must be available during the extended period: %v", err)
	}
}

func assertLifecyclePurgeDeadline(t *testing.T, view string, items []model.StorageLifecycleItem, err error, want time.Time) {
	t.Helper()
	if err != nil || len(items) != 1 || items[0].PurgeAt == nil || !items[0].PurgeAt.Equal(want) {
		t.Fatalf("%s: expected earliest deletion at %s, got %+v: %v", view, want, items, err)
	}
}

func TestStorageLifecycleBatchIsScopedAndIdempotent(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	repo, asset := startLifecycleFixture(t, db)
	setLifecycleDue(t, db, asset.ID, "expires_at")
	if err := repo.AdvanceDue(ctx); err != nil {
		t.Fatal(err)
	}
	setLifecycleDue(t, db, asset.ID, "purge_at")
	setLifecycleDue(t, db, asset.ID, "updated_at")
	batch, err := repo.PrepareBatch(ctx, 17, "delete", []uint64{asset.ID, asset.ID})
	if err != nil || len(batch.Items) != 1 {
		t.Fatalf("preview: %+v, %v", batch, err)
	}
	if _, err := repo.ConfirmBatch(ctx, 23, batch.ID); !errors.Is(err, repository.ErrStorageLifecycleConflict) {
		t.Fatalf("cross-actor confirmation: %v", err)
	}
	for range 2 {
		if applied, err := repo.ConfirmBatch(ctx, 17, batch.ID); err != nil || applied != 1 {
			t.Fatalf("confirm/replay: %d, %v", applied, err)
		}
	}
	assertLifecycleState(t, repo, asset.ID, "deleting")
	var count int64
	if err := db.Raw(`SELECT count(*) FROM storage_lifecycle_events WHERE asset_id=? AND action='delete'`, asset.ID).Scan(&count).Error; err != nil || count != 1 {
		t.Fatalf("duplicate deletion scheduling: %d, %v", count, err)
	}
}

func startLifecycleFixture(t *testing.T, db *gorm.DB) (*repository.StorageLifecycleRepository, model.Asset) {
	t.Helper()
	return startLifecycleFixtureOnBucket(t, db, 1)
}

func startLifecycleFixtureOnBucket(t *testing.T, db *gorm.DB, bucket uint64) (*repository.StorageLifecycleRepository, model.Asset) {
	t.Helper()
	ctx := t.Context()
	task := model.GenerationTask{ID: 83001, UserID: 17, Kind: "video", Status: "succeeded",
		InputJSON: datatypes.JSON(`{}`), ConfigSnapshot: datatypes.JSON(`{}`)}
	if err := db.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	asset := model.Asset{UserID: 17, StorageID: bucket, StorageKey: "g17/202610/example.mp4", ByteSize: 8, Kind: "video", Source: "generated",
		TaskID: &task.ID, GenerationOutputKey: "url:0", CreatedAt: time.Now().Add(-20 * 24 * time.Hour)}
	if err := db.Create(&asset).Error; err != nil {
		t.Fatal(err)
	}
	repo := repository.NewStorageLifecycleRepository(db)
	policy := model.StorageLifecyclePolicy{Mode: "manual", PilotUserID: 17, RetentionDays: 14, RecycleDays: 7, IncludeExisting: true, Revision: 1}
	if err := repo.SetPolicy(ctx, 17, policy); err != nil {
		t.Fatal(err)
	}
	preview, err := repo.Preview(ctx, 0, 17, bucket, "candidate", 100)
	if err != nil || len(preview) != 1 || preview[0].AssetID != asset.ID {
		t.Fatalf("preview: %+v, %v", preview, err)
	}
	if err := repo.NotifyDue(ctx); err != nil {
		t.Fatal(err)
	}
	if items, err := repo.Items(ctx, 17, 0, "", 100); err != nil || len(items) != 0 {
		t.Fatalf("preview enabled existing items without confirmation: %+v, %v", items, err)
	}
	batch, err := repo.PrepareBatch(ctx, 17, "existing", []uint64{asset.ID})
	if err != nil {
		t.Fatal(err)
	}
	if applied, err := repo.ConfirmBatch(ctx, 17, batch.ID); err != nil || applied != 1 {
		t.Fatalf("existing roster approval: %d, %v", applied, err)
	}
	if err := repo.NotifyDue(ctx); err != nil {
		t.Fatal(err)
	}
	return repo, asset
}

func assertLifecycleState(t *testing.T, repo *repository.StorageLifecycleRepository, assetID uint64, state string) {
	t.Helper()
	items, err := repo.Items(t.Context(), 17, 0, "", 100)
	if err != nil || len(items) != 1 || items[0].AssetID != assetID || items[0].State != state {
		t.Fatalf("want %s, got %+v: %v", state, items, err)
	}
}

func assertLifecycleUsage(t *testing.T, db *gorm.DB, bytes int64) {
	t.Helper()
	usage, err := repository.NewStorageQuotaRepository(db, false).Snapshot(t.Context(), 17)
	if err != nil || usage.UsedBytes != bytes {
		t.Fatalf("want %d, got %+v: %v", bytes, usage, err)
	}
}

func setLifecycleDue(t *testing.T, db *gorm.DB, id uint64, field string) {
	t.Helper()
	if err := db.Model(&model.StorageLifecycleItem{}).Where("asset_id = ?", id).UpdateColumn(field, time.Now().Add(-20*24*time.Hour)).Error; err != nil {
		t.Fatal(err)
	}
}

func markLifecycleDelete(t *testing.T, db *gorm.DB, repo *repository.StorageLifecycleRepository, id uint64) {
	t.Helper()
	setLifecycleDue(t, db, id, "purge_at")
	setLifecycleDue(t, db, id, "updated_at")
	policy, err := repo.Policy(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if err := repo.Transition(t.Context(), 17, 0, id, policy.Revision, "delete"); err != nil {
		t.Fatal(err)
	}
}

func verifyLifecyclePaused(t *testing.T, repo *repository.StorageLifecycleRepository) {
	t.Helper()
	ctx := t.Context()
	policy, err := repo.Policy(ctx)
	if err != nil {
		t.Fatal(err)
	}
	policy.Mode = "observe"
	if err := repo.SetPolicy(ctx, 17, policy); err != nil {
		t.Fatal(err)
	}
	claim, err := repo.ClaimDelete(ctx)
	if err != nil || claim.AssetID != 0 {
		t.Fatalf("paused worker claimed %+v: %v", claim, err)
	}
	policy.Revision++
	policy.Mode = "manual"
	if err := repo.SetPolicy(ctx, 17, policy); err != nil {
		t.Fatal(err)
	}
}

func completeLifecycleDeletion(t *testing.T, db *gorm.DB, repo *repository.StorageLifecycleRepository, asset model.Asset) {
	t.Helper()
	ctx := t.Context()
	local, err := storage.NewLocal(config.LocalStorage{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	if err := local.Put(ctx, asset.StorageKey, strings.NewReader("12345678"), asset.ByteSize, "video/mp4"); err != nil {
		t.Fatal(err)
	}
	claimed, err := repo.ClaimDelete(ctx)
	if err != nil || claimed.AssetID != asset.ID {
		t.Fatalf("claim: %+v, %v", claimed, err)
	}
	if err := repo.FinishDelete(ctx, claimed, "deletion_unconfirmed"); err != nil {
		t.Fatal(err)
	}
	assertLifecycleUsage(t, db, asset.ByteSize)
	if err := repo.RetryDelete(ctx, 17, asset.ID); err != nil {
		t.Fatal(err)
	}
	stores := operationTestStores{stores: map[uint64]*storage.LocalStorage{1: local}, current: 2}
	svc := service.NewStorageLifecycleService(repo, stores)
	for range 2 {
		if err := svc.Process(ctx); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := local.Stat(ctx, asset.StorageKey); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("original object remains: %v", err)
	}
	var settled int64
	if err := db.Raw(`SELECT count(*) FROM storage_lifecycle_events WHERE asset_id=? AND action='deleted'`, asset.ID).Scan(&settled).Error; err != nil || settled != 1 {
		t.Fatalf("settled=%d, err=%v", settled, err)
	}
}
