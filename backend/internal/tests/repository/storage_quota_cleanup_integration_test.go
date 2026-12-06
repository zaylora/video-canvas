package repository_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"video-canvas/internal/config"
	"video-canvas/internal/model"
	. "video-canvas/internal/repository"
	"video-canvas/internal/service"
	"video-canvas/internal/storage"
)

func TestStorageQuotaDirectCleanupFailureDoesNotBlockNextIntent(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	quota := NewStorageQuotaRepository(db, true)
	intents := NewQuotaUploadIntentRepository(db, quota)
	local, err := storage.NewLocal(config.LocalStorage{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	store := &quotaCleanupStore{Storage: local, failingKey: "staging/unavailable"}
	assets := service.NewAssetService(NewAssetRepository(db), quotaTestRegistry{store: store}, config.Storage{})
	assets.SetUploadIntents(intents)
	for _, key := range []string{"unavailable", "healthy"} {
		intent := model.AssetUploadIntent{
			UserID: 17, StorageID: 1, StorageKey: "files/" + key, StagingKey: "staging/" + key,
			DeclaredSize: 4, ExpiresAt: time.Now().Add(-2 * time.Hour),
		}
		if err := intents.Create(ctx, &intent); err != nil {
			t.Fatal(err)
		}
	}
	if count, err := assets.CleanupUploads(ctx, 1); err != nil || count != 0 {
		t.Fatalf("failed cleanup: count=%d, err=%v", count, err)
	}
	if count, err := assets.CleanupUploads(ctx, 1); err != nil || count != 1 {
		t.Fatalf("cleanup must advance to the healthy intent: count=%d, err=%v", count, err)
	}
	if snapshot, err := quota.Snapshot(ctx, 17); err != nil || snapshot.ReservedBytes != 4 {
		t.Fatalf("only the failed intent should remain reserved: %+v, %v", snapshot, err)
	}
	if err := db.Exec("UPDATE asset_upload_intents SET cleanup_retry_at = clock_timestamp()").Error; err != nil {
		t.Fatal(err)
	}
	store.failingKey = ""
	if count, err := assets.CleanupUploads(ctx, 1); err != nil || count != 1 {
		t.Fatalf("retry cleanup: count=%d, err=%v", count, err)
	}
	if snapshot, err := quota.Snapshot(ctx, 17); err != nil || snapshot.ReservedBytes != 0 {
		t.Fatalf("retry did not release its reservation: %+v, %v", snapshot, err)
	}
}

type quotaCleanupStore struct {
	storage.Storage
	failingKey string
}

func (s *quotaCleanupStore) Delete(ctx context.Context, key string) error {
	if key == s.failingKey {
		return errors.New("storage unavailable")
	}
	return s.Storage.Delete(ctx, key)
}

func TestStorageQuotaWriteCleanupRetriesInDueOrder(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	quota := NewStorageQuotaRepository(db, true)
	for _, key := range []string{"first-write", "second-write"} {
		asset := &model.Asset{UserID: 17, StorageID: 1, StorageKey: key, ByteSize: 4}
		if err := quota.BeginWrite(ctx, asset); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Exec(`UPDATE storage_quota_writes SET cleanup_after = clock_timestamp() - CASE
		WHEN storage_key = 'first-write' THEN interval '3 minutes' ELSE interval '2 minutes' END`).Error; err != nil {
		t.Fatal(err)
	}
	first, err := quota.ClaimExpiredWrites(ctx, 1)
	if err != nil || len(first) != 1 || first[0].StorageKey != "first-write" {
		t.Fatalf("first cleanup claim: %+v, %v", first, err)
	}
	if err := db.Exec(`UPDATE storage_quota_writes SET cleanup_lease_until = clock_timestamp() - interval '1 minute'
		WHERE storage_key = 'first-write'`).Error; err != nil {
		t.Fatal(err)
	}
	second, err := quota.ClaimExpiredWrites(ctx, 1)
	if err != nil || len(second) != 1 || second[0].StorageKey != "second-write" {
		t.Fatalf("eligible retry must not block an earlier due write: %+v, %v", second, err)
	}
	if err := quota.FinishWriteCleanup(ctx, second[0]); err != nil {
		t.Fatal(err)
	}
	retry, err := quota.ClaimExpiredWrites(ctx, 1)
	if err != nil || len(retry) != 1 || retry[0].StorageKey != "first-write" {
		t.Fatalf("failed write should be retryable: %+v, %v", retry, err)
	}
}
