package repository_test

import (
	"bytes"
	"fmt"
	"os"
	"slices"
	"sync"
	"testing"
	"time"

	"video-canvas/internal/config"
	"video-canvas/internal/repository"
	"video-canvas/internal/service"
)

func TestStorageQuotaS3ConcurrentUploads(t *testing.T) {
	endpoint := os.Getenv("TEST_STORAGE_S3_ENDPOINT")
	if os.Getenv("TEST_STORAGE_S3_LOAD") != "1" || endpoint == "" {
		t.Skip("需要隔离 S3 并设置 TEST_STORAGE_S3_LOAD=1")
	}
	const uploads, payloadBytes, owner = 32, 128 * 1024, 17
	ctx := t.Context()
	db := storageQuotaDB(t)
	storageRegistry := quotaS3Store(t, endpoint)
	quota := repository.NewStorageQuotaRepository(db, true)
	assets := service.NewAssetService(repository.NewAssetRepository(db), storageRegistry, config.Storage{})
	assets.SetUploadIntents(repository.NewQuotaUploadIntentRepository(db, quota))
	if err := db.Exec("UPDATE storage_quota_policies SET default_bytes = ?", uploads*payloadBytes).Error; err != nil {
		t.Fatal(err)
	}
	payload := bytes.Repeat([]byte("test"), payloadBytes/4)
	var results sync.Mutex
	latencies := make([]time.Duration, 0, uploads)
	assetIDs := make(map[uint64]struct{}, uploads)
	started := time.Now()
	t.Run("uploads", func(t *testing.T) {
		for index := range uploads {
			t.Run(fmt.Sprintf("upload-%02d", index), func(t *testing.T) {
				t.Parallel()
				start := time.Now()
				assetID := completeS3LoadUpload(t, assets, owner, payload)
				elapsed := time.Since(start)
				results.Lock()
				defer results.Unlock()
				assetIDs[assetID] = struct{}{}
				latencies = append(latencies, elapsed)
			})
		}
	})
	if len(assetIDs) != uploads {
		t.Fatalf("expected %d unique assets, got %d", uploads, len(assetIDs))
	}
	elapsed := time.Since(started)
	slices.Sort(latencies)
	t.Logf("%d uploads of %d bytes in %v (%.1f uploads/s), create + S3 POST + settle + replay p95=%v", uploads,
		payloadBytes, elapsed, float64(uploads)/elapsed.Seconds(), latencies[(95*len(latencies)-1)/100])
	snapshot, err := quota.Snapshot(ctx, owner)
	if err != nil || snapshot.UsedBytes != uploads*payloadBytes || snapshot.ReservedBytes != 0 ||
		snapshot.AvailableBytes == nil || *snapshot.AvailableBytes != 0 {
		t.Fatalf("unexpected final quota: %+v, %v", snapshot, err)
	}
}

func completeS3LoadUpload(t *testing.T, assets *service.AssetService, owner uint64, payload []byte) uint64 {
	t.Helper()
	ctx := t.Context()
	intent, err := assets.CreateUploadIntent(ctx, owner, service.UploadIntentInput{FileName: "load.txt", Size: int64(len(payload)), MimeType: "text/plain"})
	if err != nil || intent.Mode != "direct" {
		t.Fatalf("direct upload intent: %+v, %v", intent, err)
	}
	postQuotaS3Upload(t, intent, payload)
	asset, err := assets.CompleteUpload(ctx, owner, intent.IntentID)
	if err != nil || asset.ByteSize != int64(len(payload)) {
		t.Fatalf("direct upload completion: %+v, %v", asset, err)
	}
	replay, err := assets.CompleteUpload(ctx, owner, intent.IntentID)
	if err != nil || replay.ID != asset.ID {
		t.Fatalf("direct upload replay: %+v, %v", replay, err)
	}
	return asset.ID
}
