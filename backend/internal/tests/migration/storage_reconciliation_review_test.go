package migration_test

import (
	"testing"

	"video-canvas/internal/migration"
)

func TestStorageReconciliationReviewMigration(t *testing.T) {
	db := isolatedDB(t)
	if err := migration.Run(t.Context(), db, migration.Options{FS: migrationsBefore(t, "0104_"), Logger: testLogger()}); err != nil {
		t.Fatal(err)
	}
	for _, seed := range []string{
		`INSERT INTO storage_reconciliation_scans (storage_id,config_version,actor_id,direction,scan_cursor,next_cursor,checked,version_status)
		 VALUES (1,1,23,'remote','','',2,'unversioned'), (1,1,23,'remote','','',2,'unversioned')`,
		`INSERT INTO storage_reconciliation_findings (storage_id,object_key,kind,scan_id,reviewed_at,reviewed_by,review_note)
		 VALUES (1,'stale','orphan',2,clock_timestamp(),23,'old review'), (1,'current','orphan',2,clock_timestamp(),23,'current review')`,
		`INSERT INTO storage_reconciliation_reviews (finding_id,scan_id,actor_id,note)
		 VALUES (1,1,23,'old review'), (2,2,23,'current review')`,
	} {
		if err := db.Exec(seed).Error; err != nil {
			t.Fatal(err)
		}
	}
	runReal(t, db)
	var results []string
	if err := db.Raw(`SELECT object_key FROM storage_reconciliation_findings
		 WHERE reviewed_at IS NOT NULL OR reviewed_by IS NOT NULL OR review_note <> '' ORDER BY object_key`).Scan(&results).Error; err != nil {
		t.Fatal(err)
	}
	if len(results) != 1 || results[0] != "current" {
		t.Fatalf("current reviews: %v", results)
	}
	var history int64
	if err := db.Table("storage_reconciliation_reviews").Count(&history).Error; err != nil || history != 2 {
		t.Fatalf("review history: %d, %v", history, err)
	}
}
