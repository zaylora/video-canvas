package migration_test

import (
	"slices"
	"testing"

	"video-canvas/internal/migration"
)

func TestStorageUpgradePreservesLegacyReferencesAndPendingWrites(t *testing.T) {
	db := isolatedDB(t)
	before := migrationsBefore(t, "0094_")
	if err := migration.Run(t.Context(), db, migration.Options{FS: before, Logger: testLogger()}); err != nil {
		t.Fatal(err)
	}
	const seed = `
		INSERT INTO users (id, username, password) VALUES (7001, 'legacy-storage', 'fixture');
		INSERT INTO storage_configs (id, name, provider, bucket, is_default)
			VALUES (7002, 'historical', 's3', 'historical', true);
		INSERT INTO assets (id, user_id, kind, storage_id, storage_key, mime_type, byte_size, source)
			VALUES (7003, 7001, 'image', 0, 'local.png', 'image/png', 17, 'upload'),
			       (7004, 7001, 'image', 7002, 'remote.png', 'image/png', 0, 'upload');
		INSERT INTO canvas_projects (id, user_id, title, payload_json, revision)
			VALUES (7005, 7001, 'legacy canvas', '{"nodes":[{"data":{"assetId":"7003"}},{"data":{"assetId":"7004"}}]}', 4);
		INSERT INTO asset_upload_intents (user_id, storage_id, storage_key, declared_size, expires_at)
			VALUES (7001, 7002, 'legacy-pending.png', 19, now() + interval '1 hour');
		INSERT INTO generation_tasks (id, user_id, kind, model_id, provider, status, input_json, config_snapshot, next_poll_at, deadline_at)
			VALUES (7006, 7001, 'image', 'fixture', 'fixture', 'running', '{}', '{}', now(), now() + interval '1 hour');`
	if err := db.Exec(seed).Error; err != nil {
		t.Fatal(err)
	}
	runReal(t, db)
	upgraded := applied(t, db)
	if !slices.Contains(upgraded, "0103_storage_cleanup_reconciliation.sql") {
		t.Fatal("storage migrations through reconciliation must be applied")
	}
	runReal(t, db)
	if !slices.Equal(upgraded, applied(t, db)) {
		t.Fatal("restarting changed applied migration records")
	}
	for _, assertion := range []struct{ name, query string }{
		{"historical local and S3 assets", `SELECT count(*) = 2 FROM assets WHERE user_id = 7001 AND
			((id=7003 AND storage_id=0 AND storage_key='local.png' AND byte_size=17) OR
			 (id=7004 AND storage_id=7002 AND storage_key='remote.png' AND byte_size=0))`},
		{"canvas revision and reference projection", `SELECT storage_lifecycle_ready() AND
			EXISTS (SELECT FROM canvas_projects WHERE id=7005 AND revision=4) AND
			(SELECT count(*) = 2 FROM storage_lifecycle_refs WHERE source='canvas_projects'
			 AND source_key='[7005]' AND owner_id=7001 AND ref IN ('id:7003','id:7004'))`},
		{"original upload bucket and quota reservation", `SELECT count(*) = 1 FROM asset_upload_intents intent
			JOIN storage_quota_reservations reservation ON reservation.operation_key='direct:' || intent.storage_key
			AND reservation.user_id=intent.user_id WHERE intent.storage_key='legacy-pending.png'
			AND intent.storage_id=7002 AND intent.completed_at IS NULL AND reservation.bytes=19`},
		{"in-flight generation bucket", `SELECT EXISTS (SELECT FROM generation_tasks WHERE id=7006
			AND status='running' AND output_storage_id=7002)`},
	} {
		var preserved bool
		if err := db.Raw(assertion.query).Scan(&preserved).Error; err != nil || !preserved {
			t.Errorf("upgrade must preserve %s: %t, %v", assertion.name, preserved, err)
		}
	}
}

func TestStorageLifecycleSnapshotGuardUpgrade(t *testing.T) {
	db := isolatedDB(t)
	before := migrationsBefore(t, "0098_")
	if err := migration.Run(t.Context(), db, migration.Options{FS: before, Logger: testLogger()}); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`INSERT INTO canvas_projects (user_id, title, payload_json, revision)
		VALUES (7, 'existing canvas', '{"nodes":[{"data":{"assetId":"ambiguous"}}]}', 1)`).Error; err != nil {
		t.Fatal(err)
	}
	runReal(t, db)
	runReal(t, db)
	var guarded bool
	if err := db.Raw(`SELECT storage_lifecycle_ready() AND EXISTS (
		SELECT 1 FROM storage_lifecycle_refs WHERE source='canvas_projects' AND owner_id=7 AND ref='unknown'
	)`).Scan(&guarded).Error; err != nil || !guarded {
		t.Fatalf("upgrade must preserve references and keep guards enabled: %t, %v", guarded, err)
	}
	if err := db.Exec(`ALTER TABLE storage_lifecycle_items DISABLE TRIGGER bump_lifecycle_snapshots`).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Raw(`SELECT storage_lifecycle_ready()`).Scan(&guarded).Error; err != nil || guarded {
		t.Fatalf("missing snapshot guard must prevent lifecycle processing: %t, %v", guarded, err)
	}
}
