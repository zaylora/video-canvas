package repository_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"gorm.io/gorm"

	"video-canvas/internal/model"
	"video-canvas/internal/repository"
)

func TestStorageCleanupOwnerConfirmation(t *testing.T) {
	db := storageQuotaDB(t)
	asset := model.Asset{UserID: 17, StorageID: 1, StorageKey: "u17/202612/original.wav", ByteSize: 8,
		Kind: "audio", Source: "upload", FileName: "原件.wav"}
	if err := db.Create(&asset).Error; err != nil {
		t.Fatal(err)
	}
	folder := model.AssetFolder{UserID: 17, Name: "保留归档位置"}
	if err := db.Create(&folder).Error; err != nil {
		t.Fatal(err)
	}
	archive := model.AssetLibraryItem{UserID: 17, AssetID: asset.ID, FolderID: &folder.ID}
	if err := db.Create(&archive).Error; err != nil {
		t.Fatal(err)
	}
	call := storageHTTP(t, db, repository.NewStorageQuotaRepository(db, false))
	const cleanup = "/me/storage-cleanup"
	perform := func(method, path string, actor uint64, body string, status int) []byte {
		t.Helper()
		response := call(method, cleanup+path, actor, body)
		if response.Code != status {
			t.Fatalf("%s %s as %d: expected %d, got %d: %s", method, path, actor, status, response.Code, response.Body)
		}
		return response.Body.Bytes()
	}
	prepare := func(action string) string {
		t.Helper()
		body := fmt.Sprintf(`{"action":%q,"ids":["%d"]}`, action, asset.ID)
		result := perform(http.MethodPost, "/previews", 17, body, http.StatusOK)
		var envelope struct{ Data struct{ ID string } }
		if err := json.Unmarshal(result, &envelope); err != nil || envelope.Data.ID == "" {
			t.Fatalf("missing preview: %s (%v)", result, err)
		}
		return "/previews/" + envelope.Data.ID + "/confirm"
	}
	matching := perform(http.MethodGet, "/items?view=candidate&q=WAV", 17, "", http.StatusOK)
	missing := perform(http.MethodGet, "/items?view=candidate&q=%25", 17, "", http.StatusOK)
	otherOwner := perform(http.MethodGet, "/items?view=all&q=WAV", 23, "", http.StatusOK)
	if !strings.Contains(string(matching), "原件.wav") || strings.Contains(string(missing), "原件.wav") || strings.Contains(string(otherOwner), "原件.wav") {
		t.Fatalf("search matched incorrectly: %s / %s / %s", matching, missing, otherOwner)
	}
	stale := prepare("trash")
	if err := writeLifecycleCanvas(db, fmt.Sprintf(`{"assetId":"%d"}`, asset.ID)); err != nil {
		t.Fatal(err)
	}
	perform(http.MethodPost, stale, 17, "", http.StatusConflict)
	if err := db.Exec(`DELETE FROM canvas_projects WHERE user_id=23`).Error; err != nil {
		t.Fatal(err)
	}
	trash := prepare("trash")
	perform(http.MethodPost, trash, 23, "", http.StatusConflict)
	perform(http.MethodPost, trash, 17, "", http.StatusOK)
	perform(http.MethodPost, trash, 17, "", http.StatusOK)
	repo := repository.NewStorageLifecycleRepository(db)
	assertLifecycleState(t, repo, asset.ID, "trashed")
	if result := perform(http.MethodGet, "/items?view=trash&q=missing", 17, "", http.StatusOK); strings.Contains(string(result), "原件.wav") {
		t.Fatalf("trash search matched incorrectly: %s", result)
	}
	assertLifecycleUsage(t, db, asset.ByteSize)
	assertArchiveVisible(t, db, folder.ID, 0)
	restore := call(http.MethodPost, fmt.Sprintf("/me/storage-lifecycle/%d", asset.ID), 17, `{"action":"restore"}`)
	if restore.Code != http.StatusOK {
		t.Fatalf("restore asset: %d %s", restore.Code, restore.Body)
	}
	assertArchiveVisible(t, db, folder.ID, 1)
	perform(http.MethodPost, prepare("trash"), 17, "", http.StatusOK)
	perform(http.MethodPost, prepare("purge"), 17, "", http.StatusOK)
	assertLifecycleState(t, repo, asset.ID, "deleting")
	assertLifecycleUsage(t, db, asset.ByteSize)
	completeLifecycleDeletion(t, db, repo, asset)
	if result := perform(http.MethodGet, "/items?view=record&q=missing", 17, "", http.StatusOK); strings.Contains(string(result), "原件.wav") {
		t.Fatalf("record search matched incorrectly: %s", result)
	}
	assertLifecycleUsage(t, db, 0)
	var remaining int64
	if err := db.Model(&model.AssetLibraryItem{}).Where("asset_id=?", asset.ID).Count(&remaining).Error; err != nil || remaining != 0 {
		t.Fatalf("archive remained after purge: %d %v", remaining, err)
	}
}

func assertArchiveVisible(t *testing.T, db *gorm.DB, folderID uint64, want int64) {
	t.Helper()
	folders := repository.NewAssetFolderRepository(db).EnableLifecycleVisibility()
	count, err := folders.CountItems(t.Context(), 17, folderID)
	if err != nil || count != want {
		t.Fatalf("folder count: %d %v, want %d", count, err, want)
	}
	library := repository.NewAssetLibraryRepository(db).EnableLifecycleVisibility()
	items, err := library.List(t.Context(), 17, repository.LibraryItemFilter{Scope: repository.LibraryScopeFolder, FolderID: folderID, Limit: 1})
	if err != nil || int64(len(items)) != want {
		t.Fatalf("library items: %d %v, want %d", len(items), err, want)
	}
}

func TestStorageCleanupRejectsPreviewFromBeforeLatestRestore(t *testing.T) {
	for _, action := range []string{"trash", "purge"} {
		t.Run(action, func(t *testing.T) { testCleanupPreviewAcrossRestore(t, action) })
	}
}

func testCleanupPreviewAcrossRestore(t *testing.T, action string) {
	t.Helper()
	db := storageQuotaDB(t)
	asset := model.Asset{UserID: 17, StorageID: 1, StorageKey: "u17/preview.png", ByteSize: 8,
		Kind: "image", Source: "upload", FileName: "preview.png"}
	if err := db.Create(&asset).Error; err != nil {
		t.Fatal(err)
	}
	repo := repository.NewStorageLifecycleRepository(db)
	call := storageHTTP(t, db, repository.NewStorageQuotaRepository(db, false))
	prepare := func(action string) string {
		t.Helper()
		preview, err := repo.PrepareCleanup(t.Context(), asset.UserID, action, []uint64{asset.ID})
		if err != nil {
			t.Fatal(err)
		}
		return "/me/storage-cleanup/previews/" + preview.ID + "/confirm"
	}
	cycle := func() {
		t.Helper()
		if result := call(http.MethodPost, prepare("trash"), asset.UserID, ""); result.Code != http.StatusOK {
			t.Fatalf("trash: %d %s", result.Code, result.Body)
		}
		result := call(http.MethodPost, fmt.Sprintf("/me/storage-lifecycle/%d", asset.ID), asset.UserID, `{"action":"restore"}`)
		if result.Code != http.StatusOK {
			t.Fatalf("restore: %d %s", result.Code, result.Body)
		}
	}
	cycle()
	stale := prepare(action)
	cycle()
	if result := call(http.MethodPost, stale, asset.UserID, ""); result.Code != http.StatusConflict {
		t.Fatalf("stale confirmation: got %d %s, want conflict", result.Code, result.Body)
	}
	assertLifecycleState(t, repo, asset.ID, "restored")
	if result := call(http.MethodPost, prepare("purge"), asset.UserID, ""); result.Code != http.StatusOK {
		t.Fatalf("fresh purge: %d %s", result.Code, result.Body)
	}
	assertLifecycleState(t, repo, asset.ID, "deleting")
	assertLifecycleUsage(t, db, asset.ByteSize)
}

func TestStorageCleanupAdministratorHold(t *testing.T) {
	db := storageQuotaDB(t)
	if err := db.Model(&model.User{}).Where("id = 23").Update("role", model.RoleSuperAdmin).Error; err != nil {
		t.Fatal(err)
	}
	asset := model.Asset{UserID: 17, StorageID: 1, StorageKey: "u17/202612/hold.wav", ByteSize: 8,
		Kind: "audio", Source: "upload"}
	if err := db.Create(&asset).Error; err != nil {
		t.Fatal(err)
	}
	call := storageHTTP(t, db, repository.NewStorageQuotaRepository(db, false))
	path := fmt.Sprintf("/admin/storage-lifecycle/items/%d/hold", asset.ID)
	assertStatus := func(method, path string, actor uint64, body string, want int) string {
		t.Helper()
		result := call(method, path, actor, body)
		if result.Code != want {
			t.Fatalf("%s %s: want %d, got %d %s", method, path, want, result.Code, result.Body)
		}
		return result.Body.String()
	}
	const reason = `{"reason":"编辑审核中"}`
	assertStatus(http.MethodPut, path, 17, reason, http.StatusForbidden)
	assertStatus(http.MethodPut, path, 23, reason, http.StatusOK)
	result := assertStatus(http.MethodGet, "/me/storage-cleanup/items?view=all", 17, "", http.StatusOK)
	if !strings.Contains(result, `"hold_reason":"编辑审核中"`) {
		t.Fatalf("hold reason missing: %s", result)
	}
	payload := fmt.Sprintf(`{"action":"purge","ids":["%d"]}`, asset.ID)
	assertStatus(http.MethodPost, "/me/storage-cleanup/previews", 17, payload, http.StatusConflict)
	assertStatus(http.MethodDelete, path, 23, "", http.StatusOK)
	assertStatus(http.MethodPost, "/me/storage-cleanup/previews", 17, payload, http.StatusOK)
}
