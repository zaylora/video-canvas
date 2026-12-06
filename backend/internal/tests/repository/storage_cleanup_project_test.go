package repository_test

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/repository"
)

func TestStorageCleanupDeletedCanvasWindow(t *testing.T) {
	db := storageQuotaDB(t)
	asset := model.Asset{UserID: 17, StorageID: 1, StorageKey: "u17/202612/source.png", ByteSize: 24, Kind: "image", Source: "upload"}
	if err := db.Create(&asset).Error; err != nil {
		t.Fatal(err)
	}
	project := model.CanvasProject{UserID: 17, Title: "恢复测试", PayloadJSON: []byte(fmt.Sprintf(`{"nodes":[{"data":{"assetId":"%d"}}]}`, asset.ID))}
	if err := db.Create(&project).Error; err != nil {
		t.Fatal(err)
	}
	call := storageHTTP(t, db, repository.NewStorageQuotaRepository(db, false))
	projectID := idcodec.Encode(project.ID)
	projectPath := "/me/storage-cleanup/projects/canvas/" + projectID
	impact := call(http.MethodGet, projectPath, 17, "")
	if impact.Code != http.StatusOK || !strings.Contains(impact.Body.String(), `"recoverable_count":1`) ||
		!strings.Contains(impact.Body.String(), `"estimated_cleanup_bytes":"24"`) ||
		!strings.Contains(impact.Body.String(), `"kind":"canvas"`) || !strings.Contains(impact.Body.String(), `"title":"恢复测试"`) {
		t.Fatalf("project impact: %d %s", impact.Code, impact.Body)
	}
	projects := repository.NewCanvasProjectRepository(db)
	if err := projects.Delete(context.Background(), 17, project.ID); err != nil {
		t.Fatal(err)
	}
	checkState := func(reason string) {
		t.Helper()
		path := "/me/storage-cleanup/items?view=all&project_kind=canvas&project_id=" + projectID
		result := call(http.MethodGet, path, 17, "")
		if result.Code != http.StatusOK || !strings.Contains(result.Body.String(), `"reason":"`+reason+`"`) {
			t.Fatalf("want %s: %d %s", reason, result.Code, result.Body)
		}
	}
	checkState("project_recovery")
	if deleted := call(http.MethodGet, projectPath, 17, ""); deleted.Code != http.StatusOK || strings.Contains(deleted.Body.String(), `"recovery_until":null`) {
		t.Fatalf("missing restore deadline: %d %s", deleted.Code, deleted.Body)
	}
	if result := call(http.MethodPost, projectPath+"/restore", 23, ""); result.Code != http.StatusNotFound {
		t.Fatalf("cross-owner restore: %d %s", result.Code, result.Body)
	}
	if result := call(http.MethodPost, projectPath+"/restore", 17, ""); result.Code != http.StatusOK {
		t.Fatalf("restore: %d %s", result.Code, result.Body)
	}
	checkState("referenced")
	if err := projects.Delete(context.Background(), 17, project.ID); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`UPDATE storage_cleanup_projects SET deleted_at=now()-interval '8 days' WHERE kind='canvas' AND project_id=?`, project.ID).Error; err != nil {
		t.Fatal(err)
	}
	checkState("candidate")
	if result := call(http.MethodPost, projectPath+"/restore", 17, ""); result.Code != http.StatusConflict {
		t.Fatalf("expired restore: %d %s", result.Code, result.Body)
	}
}

func TestStorageCleanupRestoresDramaChildren(t *testing.T) {
	db := storageQuotaDB(t)
	projects := repository.NewDramaRepository(db)
	project := model.DramaProject{UserID: 17, Title: "恢复短剧", SourceText: "剧本", StyleKey: "real_city_film"}
	if err := projects.WithTx(t.Context(), func(tx repository.DramaTx) error { return tx.InsertProject(t.Context(), &project) }); err != nil {
		t.Fatal(err)
	}
	character := model.DramaScriptCharacter{UserID: 17, DramaID: project.ID, Name: "保留人物"}
	if err := db.Create(&character).Error; err != nil {
		t.Fatal(err)
	}
	episodes := []model.DramaEpisode{{UserID: 17, DramaID: project.ID, No: 1}, {UserID: 17, DramaID: project.ID, No: 2}}
	if err := db.Create(&episodes).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Delete(&episodes[1]).Error; err != nil {
		t.Fatal(err)
	}
	if err := projects.DeleteProject(t.Context(), 17, project.ID); err != nil {
		t.Fatal(err)
	}
	call := storageHTTP(t, db, repository.NewStorageQuotaRepository(db, false))
	path := "/me/storage-cleanup/projects/drama/" + idcodec.Encode(project.ID) + "/restore"
	if result := call(http.MethodPost, path, 17, ""); result.Code != http.StatusOK {
		t.Fatalf("restore drama: %d %s", result.Code, result.Body)
	}
	if restored, err := projects.Episodes(t.Context(), 17, project.ID); err != nil || len(restored) != 1 || restored[0].ID != episodes[0].ID {
		t.Fatalf("wrong episodes restored: %+v %v", restored, err)
	}
	if err := db.First(&model.DramaScriptCharacter{}, character.ID).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.First(&model.CanvasProject{}, project.CanvasID).Error; err != nil {
		t.Fatal(err)
	}
	if err := projects.DeleteProject(t.Context(), 17, project.ID); err != nil {
		t.Fatal(err)
	}
	projectKey := model.StorageTrashProjectKey{Kind: "drama", ID: idcodec.Encode(project.ID)}
	lifecycle := repository.NewStorageLifecycleRepository(db)
	if _, err := lifecycle.PrepareTrashPurge(t.Context(), 23, nil, false, projectKey); err == nil {
		t.Fatal("another owner prepared permanent deletion")
	}
	preview, err := lifecycle.PrepareTrashPurge(t.Context(), 17, nil, false, projectKey)
	if err != nil || len(preview.Projects) != 1 || preview.Projects[0].ContentCount == nil || *preview.Projects[0].ContentCount != 1 {
		t.Fatalf("preview deleted drama: %+v %v", preview, err)
	}
	if result := call(http.MethodPost, path, 17, ""); result.Code != http.StatusOK {
		t.Fatalf("restore during review: %d %s", result.Code, result.Body)
	}
	if _, err := lifecycle.ConfirmCleanup(t.Context(), 17, preview.ID); err == nil {
		t.Fatal("stale deletion preview accepted after restore")
	}
}
