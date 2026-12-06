package repository_test

import (
	"fmt"
	"slices"
	"testing"

	"gorm.io/datatypes"

	"video-canvas/internal/model"
)

func TestStorageLifecycleReferenceProjectionSkipsUnchangedReferences(t *testing.T) {
	db := storageQuotaDB(t)
	canvas := model.CanvasProject{UserID: 23, PayloadJSON: datatypes.JSON(`{"assetIds":[52,9999999999999999999]}`)}
	if err := db.Create(&canvas).Error; err != nil {
		t.Fatal(err)
	}
	var readProjection = func() (string, uint64) {
		t.Helper()
		var row struct {
			TransactionID string
			OwnerID       uint64
		}
		if err := db.Raw(`SELECT xmin::text AS transaction_id, owner_id FROM storage_lifecycle_refs WHERE source='canvas_projects' AND ref='id:52'`).Scan(&row).Error; err != nil {
			t.Fatal(err)
		}
		return row.TransactionID, row.OwnerID
	}
	before, owner := readProjection()
	if before == "" || owner != 23 {
		t.Fatalf("initial projection: transaction=%q owner=%d", before, owner)
	}
	if err := db.Model(&canvas).Update("payload_json", datatypes.JSON(`{"assetIds":[52,9999999999999999999],"label":"edited"}`)).Error; err != nil {
		t.Fatal(err)
	}
	if after, owner := readProjection(); after != before || owner != 23 {
		t.Fatalf("unchanged reference was rewritten: before=%q after=%q owner=%d", before, after, owner)
	}
	if err := db.Model(&canvas).Update("user_id", 17).Error; err != nil {
		t.Fatal(err)
	}
	if after, owner := readProjection(); after == before || owner != 17 {
		t.Fatalf("changed owner was not projected: before=%q after=%q owner=%d", before, after, owner)
	}
	if err := db.Model(&canvas).Update("payload_json", datatypes.JSON(`{"label":"edited"}`)).Error; err != nil {
		t.Fatal(err)
	}
	if after, _ := readProjection(); after != "" {
		t.Fatalf("removed reference was retained: transaction=%q", after)
	}
}

func TestStorageLifecycleReferenceTokensPreserveScalarSpellings(t *testing.T) {
	db := storageQuotaDB(t)
	const document = `{"sourceAssetIds":[[[1,1.0]]],"param_assets":[{"17":{},"/files/legacy.png":{}}],"other":["blob:example","https://example.test/files/encoded%20name.mp4","g2/202612/output.mp4"],"object_key":"misc/a.bin"}`
	var actual []string
	if err := db.Raw(`SELECT ref FROM storage_lifecycle_tokens(?::jsonb) ORDER BY ref`, document).Scan(&actual).Error; err != nil {
		t.Fatal(err)
	}
	expected := []string{"id:1", "id:17", "key:encoded", "key:g2/202612/output.mp4", "key:legacy.png", "key:misc/a.bin", "unknown"}
	if !slices.Equal(actual, expected) {
		t.Fatalf("token extraction changed: got %v want %v", actual, expected)
	}
}

func TestStorageLifecycleProjectionPreservesNumericSpellingChanges(t *testing.T) {
	db := storageQuotaDB(t)
	canvas := model.CanvasProject{UserID: 23, PayloadJSON: datatypes.JSON(`{"assetId":52.0}`)}
	if err := db.Create(&canvas).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&canvas).UpdateColumn("payload_json", datatypes.JSON(`{"assetId":52}`)).Error; err != nil {
		t.Fatal(err)
	}
	var refs []string
	if err := db.Raw(`SELECT ref FROM storage_lifecycle_refs WHERE source='canvas_projects' ORDER BY ref`).Scan(&refs).Error; err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(refs, []string{"id:52"}) {
		t.Fatalf("numeric spelling change was not projected: %v", refs)
	}
}

func TestStorageLifecycleProjectsHistoryDramaAndActiveJobs(t *testing.T) {
	db := storageQuotaDB(t)
	repo, asset := startLifecycleFixture(t, db)
	canvas := model.CanvasProject{UserID: 23, PayloadJSON: datatypes.JSON(`{"nodes":[]}`)}
	if err := db.Create(&canvas).Error; err != nil {
		t.Fatal(err)
	}
	priorGraph := fmt.Sprintf(`{"nodes":[{"data":{"paramAssets":{"%d":{}},"params":{"images":["%d"]}}}]}`, asset.ID, asset.ID)
	assertMatches := func(source, ref string, expected int64) {
		t.Helper()
		var count int64
		if err := db.Raw(`SELECT count(*) FROM storage_lifecycle_refs WHERE source=? AND ref=?`, source, ref).Scan(&count).Error; err != nil || count != expected {
			t.Fatalf("%s %s: got %d, want %d: %v", source, ref, count, expected, err)
		}
	}
	ref := fmt.Sprintf("id:%d", asset.ID)
	checkpoint := model.CanvasCollaborationCheckpoint{CanvasID: canvas.ID, Epoch: 1, Revision: 1, PayloadJSON: datatypes.JSON(priorGraph)}
	if err := db.Create(&checkpoint).Error; err != nil {
		t.Fatal(err)
	}
	assertMatches("canvas_collaboration_checkpoints", ref, 1)
	undo := model.CanvasCollaborationEvent{CanvasID: canvas.ID, Epoch: 1, Revision: 2, ActorID: 23, OpID: "fixture", Changes: datatypes.JSON(`[]`), Undo: datatypes.JSON(priorGraph)}
	if err := db.Create(&undo).Error; err != nil {
		t.Fatal(err)
	}
	assertMatches("canvas_collaboration_events", ref, 1)
	timeline := model.DramaEpisodeTimeline{UserID: 23, EpisodeID: 71, Tracks: datatypes.JSON(`[]`), Imports: datatypes.JSON(fmt.Sprintf(`[%d]`, asset.ID))}
	if err := db.Create(&timeline).Error; err != nil {
		t.Fatal(err)
	}
	assertMatches("drama_episode_timelines", ref, 1)
	task := model.GenerationTask{ID: 83002, UserID: 23, Kind: "video", Status: "queued", ConfigSnapshot: datatypes.JSON(`{}`),
		InputJSON: datatypes.JSON(fmt.Sprintf(`{"videos":["%d"]}`, asset.ID))}
	if err := db.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	assertMatches("generation_tasks", ref, 1)
	if err := db.Model(&task).Update("status", "succeeded").Error; err != nil {
		t.Fatal(err)
	}
	assertMatches("generation_tasks", ref, 0)
	items, err := repo.Preview(t.Context(), 0, 17, 0, "referenced", 100)
	if err != nil || len(items) != 1 || items[0].AssetID != asset.ID {
		t.Fatalf("historical references not protected: %+v, %v", items, err)
	}
}

func TestStorageLifecycleMissingProjectionFailClosed(t *testing.T) {
	db := storageQuotaDB(t)
	repo, asset := startLifecycleFixture(t, db)
	setLifecycleDue(t, db, asset.ID, "expires_at")
	if err := db.Exec(`ALTER TABLE canvas_projects DISABLE TRIGGER lifecycle_project_refs`).Error; err != nil {
		t.Fatal(err)
	}
	items, err := repo.Preview(t.Context(), 0, 17, 0, "projection_incomplete", 100)
	if err != nil || len(items) != 1 || items[0].AssetID != asset.ID {
		t.Fatalf("unready projection failed open: %+v, %v", items, err)
	}
	if err := repo.AdvanceDue(t.Context()); err != nil {
		t.Fatal(err)
	}
	assertLifecycleState(t, repo, asset.ID, "restored")
}
