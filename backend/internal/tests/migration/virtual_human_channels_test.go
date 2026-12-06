package migration_test

import (
	"context"
	"testing"

	"video-canvas/internal/migration"
)

func TestVirtualHumanChannelsPreserveFilingQueue(t *testing.T) {
	ctx := context.Background()
	db := connect(t, newSchema(t))
	if err := migration.Run(ctx, db, migration.Options{FS: migrationsBefore(t, "0097_", "0086_"), Logger: testLogger()}); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`INSERT INTO virtual_human_images
		(id, user_id, human_id, asset_id, channel_key, ark_asset_id, status, filing_phase, filing_batch_id, filing_revision, filing_next_at, filing_request_id)
		VALUES (10, 1, 2, 3, 'ark', 'asset-ark', 'pending', 'processing', 7, 5, now(), 'ark-request')`).Error; err != nil {
		t.Fatal(err)
	}
	runReal(t, db)
	var count int64
	err := db.Table("virtual_human_image_filings").
		Where("user_id = 1 AND image_id = 10 AND channel_key = 'ark' AND ark_asset_id = 'asset-ark'").
		Where("filing_phase = 'processing' AND filing_batch_id = 7 AND filing_revision = 5").
		Where("filing_next_at IS NOT NULL AND filing_request_id = 'ark-request'").Count(&count).Error
	if err != nil || count != 1 {
		t.Fatalf("应保留原渠道的备案记录及队列进度，匹配 %d 条：%v", count, err)
	}
}
