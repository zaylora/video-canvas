package repository_test

import (
	"context"
	"slices"
	"testing"
	"time"

	"gorm.io/gorm"

	"video-canvas/internal/model"
	"video-canvas/internal/repository"
)

func TestStorageInstanceRetentionPreservesRecentObservations(t *testing.T) {
	db := storageQuotaDB(t)
	repo := repository.NewStorageConfigRepository(db)
	if err := db.Exec(`INSERT INTO storage_instance_observations (id, hostname, storage_id, revision, observed_at)
		VALUES ('expired', 'old', 1, 1, now() - INTERVAL '49 hours'),
		       ('retained', 'older', 1, 2, now() - INTERVAL '47 hours'),
		       ('visible', 'current', 1, 3, now() - INTERVAL '23 hours')`).Error; err != nil {
		t.Fatal(err)
	}
	assertStorageInstanceCleanup(t.Context(), t, repo, 1)
	assertStorageInstanceCleanup(t.Context(), t, repo, 0)
	assertStorageInstanceIDs(t, db, "retained", "visible")
	rows, err := repo.StorageInstances(t.Context(), time.Now())
	if err != nil || len(rows) != 1 || rows[0].ID != "visible" || rows[0].Revision != 3 {
		t.Fatalf("expected the same recent observation after cleanup, got %+v: %v", rows, err)
	}
}

func TestStorageInstanceRetentionBatchesCanOverlap(t *testing.T) {
	db := storageQuotaDB(t)
	if err := db.Exec(`INSERT INTO storage_instance_observations (id, hostname, storage_id, revision, observed_at)
		SELECT 'old-' || series, 'old', 1, 0, now() - INTERVAL '49 hours' + series * INTERVAL '1 second'
		FROM generate_series(1, 503) AS series`).Error; err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	second := repository.NewStorageConfigRepository(db)
	if err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		assertStorageInstanceCleanup(ctx, t, repository.NewStorageConfigRepository(tx), 500)
		assertStorageInstanceCleanup(ctx, t, second, 3)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	assertStorageInstanceCleanup(ctx, t, second, 0)
	assertStorageInstanceIDs(t, db)
}

func TestStorageInstanceRetentionSkipsConcurrentHeartbeat(t *testing.T) {
	db := storageQuotaDB(t)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	repo := repository.NewStorageConfigRepository(db)
	if err := repo.SetDefault(ctx, 1); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`INSERT INTO storage_instance_observations (id, hostname, storage_id, revision, observed_at)
		VALUES ('resumed', 'live', 1, 0, now() - INTERVAL '50 hours'),
		       ('expired', 'old', 1, 0, now() - INTERVAL '49 hours')`).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := repository.NewStorageConfigRepository(tx).ObserveStorageInstance(ctx, "resumed", "live", false, 1); err != nil {
			return err
		}
		assertStorageInstanceCleanup(ctx, t, repo, 1)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	assertStorageInstanceCleanup(ctx, t, repo, 0)
	assertStorageInstanceIDs(t, db, "resumed")
	rows, err := repo.StorageInstances(ctx, time.Now())
	if err != nil || len(rows) != 1 || rows[0].ID != "resumed" {
		t.Fatalf("expected the refreshed observation to be visible, got %+v: %v", rows, err)
	}
}

func assertStorageInstanceCleanup(ctx context.Context, t *testing.T, repo *repository.StorageConfigRepository, want int64) {
	t.Helper()
	if deleted, err := repo.CleanupStorageInstances(ctx); err != nil || deleted != want {
		t.Fatalf("cleanup deleted %d, want %d: %v", deleted, want, err)
	}
}

func assertStorageInstanceIDs(t *testing.T, db *gorm.DB, want ...string) {
	t.Helper()
	var ids []string
	if err := db.Model(&model.StorageInstanceObservation{}).Order("id ASC").Pluck("id", &ids).Error; err != nil || !slices.Equal(ids, want) {
		t.Fatalf("instance IDs = %v, want %v: %v", ids, want, err)
	}
}
