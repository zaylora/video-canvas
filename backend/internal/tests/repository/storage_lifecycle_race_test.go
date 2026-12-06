package repository_test

import (
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"gorm.io/gorm"

	"video-canvas/internal/model"
	"video-canvas/internal/repository"
)

func TestStorageLifecycleRejectsReferenceFromStaleSnapshot(t *testing.T) {
	for _, stage := range []string{"trash", "delete"} {
		t.Run(stage, func(t *testing.T) {
			db := storageQuotaDB(t)
			repo, asset := startLifecycleFixture(t, db)
			setLifecycleDue(t, db, asset.ID, "expires_at")
			writer := db.WithContext(t.Context()).Begin(&sql.TxOptions{Isolation: sql.LevelSerializable})
			defer writer.Rollback()
			var snapshot string
			if err := writer.Raw(`SELECT pg_current_snapshot()::text`).Scan(&snapshot).Error; err != nil {
				t.Fatal(err)
			}
			if stage == "delete" {
				if err := repo.AdvanceDue(t.Context()); err != nil {
					t.Fatal(err)
				}
				setLifecycleDue(t, db, asset.ID, "purge_at")
				setLifecycleDue(t, db, asset.ID, "updated_at")
			}
			if err := repo.Transition(t.Context(), 17, 0, asset.ID, 2, stage); err != nil {
				t.Fatal(err)
			}
			err := writeLifecycleCanvas(writer, fmt.Sprintf(`{"assetId":"%d"}`, asset.ID))
			if err == nil {
				err = writer.Commit().Error
			}
			var postgresErr *pgconn.PgError
			if !errors.As(err, &postgresErr) || postgresErr.Code != "40001" {
				t.Fatalf("stale reference write must retry its transaction, got %v", err)
			}
		})
	}
}

func TestStorageLifecycleRejectsUnknownReferenceFromStaleSnapshot(t *testing.T) {
	db := storageQuotaDB(t)
	repo, asset := startLifecycleFixture(t, db)
	setLifecycleDue(t, db, asset.ID, "expires_at")
	if err := repo.AdvanceDue(t.Context()); err != nil {
		t.Fatal(err)
	}
	writer := db.WithContext(t.Context()).Begin(&sql.TxOptions{Isolation: sql.LevelSerializable})
	defer writer.Rollback()
	var snapshot string
	if err := writer.Raw(`SELECT pg_current_snapshot()::text`).Scan(&snapshot).Error; err != nil {
		t.Fatal(err)
	}
	markLifecycleDelete(t, db, repo, asset.ID)
	err := writeLifecycleCanvas(writer, `{"assetId":"ambiguous"}`)
	if err == nil {
		err = writer.Commit().Error
	}
	var postgresErr *pgconn.PgError
	if !errors.As(err, &postgresErr) || postgresErr.Code != "40001" {
		t.Fatalf("stale ambiguous reference must retry its transaction, got %v", err)
	}
}

func TestStorageLifecycleClaimProtectsExistingProjection(t *testing.T) {
	db := storageQuotaDB(t)
	repo, asset := startLifecycleFixture(t, db)
	setLifecycleDue(t, db, asset.ID, "expires_at")
	if err := repo.AdvanceDue(t.Context()); err != nil {
		t.Fatal(err)
	}
	markLifecycleDelete(t, db, repo, asset.ID)
	for _, ref := range []string{fmt.Sprintf("id:%d", asset.ID), "key:" + asset.StorageKey, "unknown"} {
		if err := db.Exec(`INSERT INTO storage_lifecycle_refs (source,source_key,ref) VALUES ('canvas_projects','restored-fixture',?)`, ref).Error; err != nil {
			t.Fatal(err)
		}
		item, err := repo.ClaimDelete(t.Context())
		if err != nil || item.AssetID != 0 {
			t.Fatalf("claimed asset with projected reference %q: %+v, %v", ref, item, err)
		}
		if err := db.Exec(`DELETE FROM storage_lifecycle_refs WHERE source_key='restored-fixture'`).Error; err != nil {
			t.Fatal(err)
		}
	}
	item, err := repo.ClaimDelete(t.Context())
	if err != nil || item.AssetID != asset.ID {
		t.Fatalf("unreferenced item was not claimable: %+v, %v", item, err)
	}
	assertLifecycleUsage(t, db, asset.ByteSize)
}

func TestStorageLifecycleMixedReferenceWriteDoesNotDeadlock(t *testing.T) {
	db := storageQuotaDB(t)
	repo, asset := startLifecycleFixture(t, db)
	setLifecycleDue(t, db, asset.ID, "expires_at")
	writer := db.WithContext(t.Context()).Begin()
	defer writer.Rollback()
	if err := writer.Exec(`SET LOCAL lock_timeout = '750ms'`).Error; err != nil {
		t.Fatal(err)
	}
	if err := writeLifecycleCanvas(writer, fmt.Sprintf(`{"assetId":"%d"}`, asset.ID)); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- repo.Transition(t.Context(), 17, 0, asset.ID, 2, "trash") }()
	waitLifecycleLock(t, db, "SELECT * FROM assets")
	err := writeLifecycleCanvas(writer, `{"assetId":"ambiguous"}`)
	if rollbackErr := writer.Rollback().Error; rollbackErr != nil {
		t.Fatal(rollbackErr)
	}
	if trashErr := awaitLifecycle(t, done); trashErr != nil {
		t.Fatal(trashErr)
	}
	var postgresErr *pgconn.PgError
	if !errors.As(err, &postgresErr) || postgresErr.Code != "40001" {
		t.Fatalf("ambiguous reference must fail fast with a retryable conflict, got %v", err)
	}
}

func TestStorageLifecycleReferenceCommitsBeforeRecycling(t *testing.T) {
	db := storageQuotaDB(t)
	repo, asset := startLifecycleFixture(t, db)
	setLifecycleDue(t, db, asset.ID, "expires_at")
	tx := db.Begin()
	defer tx.Rollback()
	if err := writeLifecycleCanvas(tx, fmt.Sprintf(`{"assetId":"%d"}`, asset.ID)); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- repo.AdvanceDue(t.Context()) }()
	waitLifecycleLock(t, db, "SELECT * FROM assets")
	if err := tx.Commit().Error; err != nil {
		t.Fatal(err)
	}
	if err := awaitLifecycle(t, done); err != nil {
		t.Fatal(err)
	}
	assertLifecycleState(t, repo, asset.ID, "restored")
	assertLifecycleUsage(t, db, asset.ByteSize)
}

func TestStorageLifecycleDeletionCommitsBeforeNewReference(t *testing.T) {
	db := storageQuotaDB(t)
	repo, asset := startLifecycleFixture(t, db)
	setLifecycleDue(t, db, asset.ID, "expires_at")
	if err := repo.AdvanceDue(t.Context()); err != nil {
		t.Fatal(err)
	}
	setLifecycleDue(t, db, asset.ID, "purge_at")
	setLifecycleDue(t, db, asset.ID, "updated_at")
	if err := db.Exec(`CREATE FUNCTION hold_lifecycle_mark() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
		IF NEW.state='deleting' THEN PERFORM pg_advisory_xact_lock(168,200); END IF; RETURN NEW; END $$;
		CREATE TRIGGER hold_lifecycle_mark BEFORE UPDATE ON storage_lifecycle_items FOR EACH ROW EXECUTE FUNCTION hold_lifecycle_mark()`).Error; err != nil {
		t.Fatal(err)
	}
	gate := db.Begin()
	defer gate.Rollback()
	if err := gate.Exec(`SELECT pg_advisory_xact_lock(168,200)`).Error; err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- repo.Transition(t.Context(), 17, 0, asset.ID, 2, "delete") }()
	waitLifecycleLock(t, db, "SET state='deleting'")
	writer := make(chan error, 1)
	go func() { writer <- writeLifecycleCanvas(db, fmt.Sprintf(`{"src":"/files/%s"}`, asset.StorageKey)) }()
	waitLifecycleLock(t, db, `INSERT INTO "canvas_projects"`)
	if err := gate.Commit().Error; err != nil {
		t.Fatal(err)
	}
	if err := awaitLifecycle(t, done); err != nil {
		t.Fatal(err)
	}
	if err := awaitLifecycle(t, writer); err == nil || !strings.Contains(err.Error(), "referenced asset is unavailable") {
		t.Fatalf("reference write failed open: %v", err)
	}
	if err := repo.Transition(t.Context(), 17, 17, asset.ID, 0, "restore"); !errors.Is(err, repository.ErrStorageLifecycleConflict) {
		t.Fatalf("deleted asset was restored: %v", err)
	}
}

func writeLifecycleCanvas(db *gorm.DB, data string) error {
	return db.Create(&model.CanvasProject{UserID: 23, Title: "shared canvas", PayloadJSON: []byte(fmt.Sprintf(`{"nodes":[{"data":%s}]}`, data))}).Error
}

func waitLifecycleLock(t *testing.T, db *gorm.DB, query string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		var found bool
		if err := db.Raw(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'
			AND pid <> pg_backend_pid() AND strpos(query,?)>0)`, query).Scan(&found).Error; err != nil {
			t.Fatal(err)
		}
		if found {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("did not observe lock wait for %q", query)
}

func awaitLifecycle(t *testing.T, done chan error) error {
	t.Helper()
	select {
	case err := <-done:
		return err
	case <-time.After(5 * time.Second):
		t.Fatal("lifecycle transaction did not finish")
		return nil
	}
}
