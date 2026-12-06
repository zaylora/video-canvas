package migration_test

import (
	"context"
	"errors"
	"os"
	"strconv"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"gorm.io/gorm"

	"video-canvas/internal/migration"
)

func TestStorageLifecycleProjectionUsesLocalJITSetting(t *testing.T) {
	db := isolatedDB(t)
	runReal(t, db)
	for _, signature := range []string{"storage_lifecycle_tokens(jsonb)", "storage_lifecycle_project_refs()"} {
		var disabled bool
		err := db.Raw(`SELECT COALESCE(proconfig @> ARRAY['jit=off'], false) FROM pg_proc WHERE oid=?::regprocedure`, signature).Scan(&disabled).Error
		if err != nil || !disabled {
			t.Fatalf("projection function %s must disable JIT locally: %t, %v", signature, disabled, err)
		}
	}
}

func TestStorageUpgradeUnderLoad(t *testing.T) {
	countText := os.Getenv("TEST_STORAGE_UPGRADE_CANVASES")
	if countText == "" {
		t.Skip("设置 TEST_STORAGE_UPGRADE_CANVASES 后运行迁移负载测试")
	}
	count, err := strconv.Atoi(countText)
	if err != nil || count < 1000 || count > 500000 {
		t.Fatal("TEST_STORAGE_UPGRADE_CANVASES 必须在 1000 到 500000 之间")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Minute)
	defer cancel()
	db := isolatedDB(t).WithContext(ctx)
	if err := migration.Run(ctx, db, migration.Options{FS: migrationsBefore(t, "0094_"), Logger: testLogger()}); err != nil {
		t.Fatal(err)
	}
	seedStorageUpgradeLoad(t, db, count)
	if err := migration.Run(ctx, db, migration.Options{FS: migrationsBefore(t, "0097_"), Logger: testLogger()}); err != nil {
		t.Fatal(err)
	}
	migrationDone := make(chan error, 1)
	go func() { migrationDone <- migration.Run(ctx, db, migration.Options{Logger: testLogger()}) }()
	defer func() { cancel(); <-migrationDone }()
	if err := observeStorageUpgradeLock(t, db, migrationDone); err != nil {
		t.Fatal(err)
	}
	var rows []struct {
		Filename   string
		DurationMs int64
	}
	if err := db.Raw(`SELECT filename, duration_ms FROM schema_migrations WHERE filename >= '0094_' ORDER BY filename`).Scan(&rows).Error; err != nil {
		t.Fatal(err)
	}
	t.Logf("canvases=%d migration timings (ms): %v", count, rows)
	var projected int64
	if err := db.Raw(`SELECT count(*) FROM storage_lifecycle_refs WHERE source='canvas_projects'`).Scan(&projected).Error; err != nil || projected != int64(count)*16 {
		t.Fatalf("reference projection: %d, %v", projected, err)
	}
}

func seedStorageUpgradeLoad(t *testing.T, db *gorm.DB, count int) {
	t.Helper()
	const seedAssets = `INSERT INTO assets (user_id, kind, storage_key, mime_type, byte_size, source)
		SELECT 1, 'image', 'g1/202612/' || fixture || '.png', 'image/png', 4096, 'upload'
		FROM generate_series(1, ?::int) AS fixture`
	const seedCanvases = `INSERT INTO canvas_projects (user_id, title, payload_json)
		SELECT 1, 'fixture ' || canvas, jsonb_build_object('nodes', jsonb_agg(jsonb_build_object(
			'id', 'node-' || node, 'position', jsonb_build_object('x', node * 11, 'y', node * 23),
			'data', jsonb_build_object('label', 'Image', 'assetId', indexed.asset,
			'url', '/files/g1/202612/' || indexed.asset || '.png'))))
		FROM generate_series(1, ?::int) AS canvas CROSS JOIN generate_series(0, 7) AS node
		CROSS JOIN LATERAL (SELECT 1 + (canvas - 1 + node) % ?::int AS asset) AS indexed GROUP BY canvas`
	for _, fixture := range []struct {
		query string
		args  []any
	}{{seedAssets, []any{count}}, {seedCanvases, []any{count, count}}} {
		if err := db.Exec(fixture.query, fixture.args...).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Exec(`ANALYZE assets; ANALYZE canvas_projects`).Error; err != nil {
		t.Fatal(err)
	}
}

func observeStorageUpgradeLock(t *testing.T, db *gorm.DB, migrationDone chan error) error {
	t.Helper()
	timer := time.NewTicker(20 * time.Millisecond)
	defer timer.Stop()
	for range timer.C {
		select {
		case result := <-migrationDone:
			migrationDone <- result
			if result != nil {
				return result
			}
			return errors.New("migration completed without an observed canvas write lock")
		default:
		}
		var locked bool
		if err := db.Raw(`SELECT EXISTS (SELECT 1 FROM pg_locks WHERE relation='canvas_projects'::regclass
			AND mode='ShareRowExclusiveLock' AND granted)`).Scan(&locked).Error; err != nil {
			return err
		}
		if locked {
			return probeStorageUpgradeCanvas(t, db, migrationDone)
		}
	}
	return nil
}

func probeStorageUpgradeCanvas(t *testing.T, db *gorm.DB, migrationDone chan error) error {
	t.Helper()
	started := time.Now()
	var revision int
	if err := db.Raw(`SELECT revision FROM canvas_projects WHERE id=1`).Scan(&revision).Error; err != nil || revision != 1 {
		t.Fatalf("canvas read during migration: revision=%d, %v", revision, err)
	}
	t.Logf("canvas read during migration: %v", time.Since(started))
	started = time.Now()
	err := db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec(`SET LOCAL lock_timeout = '100ms'`).Error; err != nil {
			return err
		}
		return tx.Exec(`UPDATE canvas_projects SET updated_at=now() WHERE id=1`).Error
	})
	var lockError *pgconn.PgError
	if !errors.As(err, &lockError) || lockError.Code != "55P03" {
		t.Fatalf("expected a blocked canvas write: %v", err)
	}
	t.Logf("canvas write timed out after %v (SQLSTATE %s)", time.Since(started), lockError.Code)
	started = time.Now()
	if err := db.Exec(`UPDATE canvas_projects SET updated_at=now() WHERE id=1`).Error; err != nil {
		return err
	}
	t.Logf("canvas write without lock timeout resumed after %v", time.Since(started))
	result := <-migrationDone
	migrationDone <- result
	return result
}
