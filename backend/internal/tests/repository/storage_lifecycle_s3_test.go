package repository_test

import (
	"errors"
	"os"
	"strings"
	"sync"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/repository"
	"video-canvas/internal/service"
	"video-canvas/internal/storage"
)

func TestStorageLifecycleS3MissingObjectNeedsDeletionEvidence(t *testing.T) {
	endpoint := os.Getenv("TEST_STORAGE_S3_ENDPOINT")
	if endpoint == "" {
		t.Skip("未设置 TEST_STORAGE_S3_ENDPOINT")
	}
	ctx := t.Context()
	db := storageQuotaDB(t)
	configRepo := repository.NewStorageConfigRepository(db)
	secrets := service.NewAIConfigService(repository.NewAIConfigRepository(db), nil, nil, "lifecycle fixture encryption key")
	bucket := addOperationsS3Bucket(t, configRepo, secrets, endpoint, 2)
	_, _, stores := newOperationsInstance(db, secrets)
	repo, asset := startLifecycleFixtureOnBucket(t, db, bucket.ID)
	setLifecycleDue(t, db, asset.ID, "expires_at")
	if err := repo.AdvanceDue(ctx); err != nil {
		t.Fatal(err)
	}
	markLifecycleDelete(t, db, repo, asset.ID)
	lifecycle := service.NewStorageLifecycleService(repo, stores)
	for range 2 {
		if err := lifecycle.Process(ctx); err != nil {
			t.Fatal(err)
		}
		assertLifecycleState(t, repo, asset.ID, "deleting")
		assertLifecycleUsage(t, db, asset.ByteSize)
		items, err := repo.Items(ctx, asset.UserID, 0, "failed", 100)
		if err != nil || len(items) != 1 || items[0].LastError != "object_missing_unverified" {
			t.Fatalf("expected an unexplained missing object: %+v, %v", items, err)
		}
		if err := repo.RetryDelete(ctx, 17, asset.ID); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := lifecycle.ReconcileStorage(ctx, 17, model.StorageReconciliationScan{StorageID: bucket.ID, Direction: "registered"}); err != nil {
		t.Fatal(err)
	}
	findings, err := repo.ReconciliationFindings(ctx, model.StorageReconciliationFilter{StorageID: bucket.ID, Kind: "missing"})
	if err != nil || len(findings) != 1 || findings[0].AssetID != asset.ID || findings[0].ObjectKey != asset.StorageKey {
		t.Fatalf("expected the unexplained missing object in reconciliation: %+v, %v", findings, err)
	}
}

func TestStorageLifecycleS3DeletionAfterSettlementFailure(t *testing.T) {
	endpoint := os.Getenv("TEST_STORAGE_S3_ENDPOINT")
	if endpoint == "" {
		t.Skip("未设置 TEST_STORAGE_S3_ENDPOINT")
	}
	ctx := t.Context()
	db := storageQuotaDB(t)
	configRepo := repository.NewStorageConfigRepository(db)
	secrets := service.NewAIConfigService(repository.NewAIConfigRepository(db), nil, nil, "lifecycle fixture encryption key")
	first := addOperationsS3Bucket(t, configRepo, secrets, endpoint, 2)
	second := addOperationsS3Bucket(t, configRepo, secrets, endpoint, 3)
	if err := configRepo.SetDefault(ctx, second.ID); err != nil {
		t.Fatal(err)
	}
	_, _, storesA := newOperationsInstance(db, secrets)
	_, _, storesB := newOperationsInstance(db, secrets)
	firstHandle, err := storesA.Get(ctx, first.ID)
	if err != nil {
		t.Fatal(err)
	}
	secondHandle, err := storesB.Default(ctx)
	if err != nil {
		t.Fatal(err)
	}
	repo, asset := startLifecycleFixtureOnBucket(t, db, first.ID)
	for _, handle := range []*storage.Handle{firstHandle, secondHandle} {
		if err := handle.Storage.Put(ctx, asset.StorageKey, strings.NewReader("12345678"), asset.ByteSize, "video/mp4"); err != nil {
			t.Fatal(err)
		}
	}
	setLifecycleDue(t, db, asset.ID, "expires_at")
	if err := repo.AdvanceDue(ctx); err != nil {
		t.Fatal(err)
	}
	if err := service.NewStorageLifecycleService(repo, storesA).UserAction(ctx, asset.UserID, asset.ID, "purge"); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`CREATE FUNCTION fail_lifecycle_settlement() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
		RAISE EXCEPTION 'fixture rejects settlement'; END $$;
		CREATE TRIGGER fail_lifecycle_settlement BEFORE DELETE ON assets FOR EACH ROW EXECUTE FUNCTION fail_lifecycle_settlement()`).Error; err != nil {
		t.Fatal(err)
	}
	if err := service.NewStorageLifecycleService(repo, storesA).Process(ctx); err == nil {
		t.Fatal("expected settlement transaction failure")
	}
	if _, err := firstHandle.Storage.(storage.Statter).Stat(ctx, asset.StorageKey); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("original object remained: %v", err)
	}
	assertLifecycleState(t, repo, asset.ID, "deleting")
	assertLifecycleUsage(t, db, asset.ByteSize)
	if err := db.Exec(`DROP TRIGGER fail_lifecycle_settlement ON assets`).Error; err != nil {
		t.Fatal(err)
	}
	setLifecycleDue(t, db, asset.ID, "lease_until")
	var workers sync.WaitGroup
	results := make(chan error, 2)
	for _, stores := range []*storage.Registry{storesA, storesB} {
		workers.Go(func() {
			results <- service.NewStorageLifecycleService(repository.NewStorageLifecycleRepository(db), stores).Process(ctx)
		})
	}
	workers.Wait()
	close(results)
	for err := range results {
		if err != nil {
			t.Fatal(err)
		}
	}
	assertLifecycleState(t, repo, asset.ID, "deleted")
	assertLifecycleUsage(t, db, 0)
	if err := service.NewStorageLifecycleService(repo, storesA).UserAction(ctx, asset.UserID, asset.ID, "purge"); err != nil {
		t.Fatalf("completed purge was not replayable: %v", err)
	}
	if _, err := secondHandle.Storage.(storage.Statter).Stat(ctx, asset.StorageKey); err != nil {
		t.Fatalf("deletion touched current default: %v", err)
	}
	var count int64
	if err := db.Model(&model.StorageLifecycleItem{}).Where("asset_id=? AND attempts=2", asset.ID).Count(&count).Error; err != nil || count != 1 {
		t.Fatalf("expected one retry to claim the object: %d %v", count, err)
	}
}

func TestStorageCleanupS3OwnerDeletionPreservesIndependentCopy(t *testing.T) {
	endpoint := os.Getenv("TEST_STORAGE_S3_ENDPOINT")
	if endpoint == "" {
		t.Skip("未设置 TEST_STORAGE_S3_ENDPOINT")
	}
	ctx := t.Context()
	db := storageQuotaDB(t)
	secrets := service.NewAIConfigService(repository.NewAIConfigRepository(db), nil, nil, "cleanup fixture encryption key")
	bucket := addOperationsS3Bucket(t, repository.NewStorageConfigRepository(db), secrets, endpoint, 2)
	_, _, stores := newOperationsInstance(db, secrets)
	handle, err := stores.Get(ctx, bucket.ID)
	if err != nil {
		t.Fatal(err)
	}
	original := model.Asset{UserID: 17, StorageID: bucket.ID, StorageKey: "u17/202612/original.wav", ByteSize: 8, Kind: "audio", Source: "upload"}
	independent := model.Asset{UserID: 23, StorageID: bucket.ID, StorageKey: "u23/202612/copy.wav", ByteSize: 8, Kind: "audio", Source: "upload"}
	for _, asset := range []*model.Asset{&original, &independent} {
		if err := handle.Storage.Put(ctx, asset.StorageKey, strings.NewReader("12345678"), asset.ByteSize, "audio/wav"); err != nil {
			t.Fatal(err)
		}
		if err := db.Create(asset).Error; err != nil {
			t.Fatal(err)
		}
	}
	repo := repository.NewStorageLifecycleRepository(db)
	move, err := repo.PrepareCleanup(ctx, original.UserID, "trash", []uint64{original.ID})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := repo.ConfirmCleanup(ctx, original.UserID, move.ID); err != nil {
		t.Fatal(err)
	}
	preview, err := repo.PrepareTrashPurge(ctx, original.UserID, []uint64{original.ID}, false)
	if err != nil {
		t.Fatal(err)
	}
	if applied, err := repo.ConfirmCleanup(ctx, original.UserID, preview.ID); err != nil || applied != 1 {
		t.Fatalf("confirm original deletion: applied=%d, %v", applied, err)
	}
	assertLifecycleUsage(t, db, original.ByteSize)
	if receipt, err := repo.StorageTrashReceipt(ctx, original.UserID, preview.ID); err != nil || receipt.PendingCount != 1 || receipt.ReleasedBytes != 0 {
		t.Fatalf("pending receipt: %+v %v", receipt, err)
	}
	if err := service.NewStorageLifecycleService(repo, stores).Process(ctx); err != nil {
		t.Fatal(err)
	}
	assertLifecycleState(t, repo, original.ID, "deleted")
	if receipt, err := repo.StorageTrashReceipt(ctx, original.UserID, preview.ID); err != nil || receipt.PendingCount != 0 || receipt.ReleasedBytes != original.ByteSize {
		t.Fatalf("settled receipt: %+v %v", receipt, err)
	}
	statter := handle.Storage.(storage.Statter)
	if _, err := statter.Stat(ctx, original.StorageKey); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("original object remained: %v", err)
	}
	if _, err := statter.Stat(ctx, independent.StorageKey); err != nil {
		t.Fatalf("independent object unavailable: %v", err)
	}
	users := repository.NewUserRepository(db)
	for owner, expected := range map[uint64]int64{original.UserID: 0, independent.UserID: independent.ByteSize} {
		usage, err := users.StorageUsage(ctx, owner)
		if err != nil || usage.UsedBytes != expected {
			t.Fatalf("owner %d usage: %d, want %d, %v", owner, usage.UsedBytes, expected, err)
		}
	}
}
