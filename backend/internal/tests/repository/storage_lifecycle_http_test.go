package repository_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/repository"
)

func TestStorageLifecycleOwnerPurgeRequiresEnabledPolicyAndSafeItem(t *testing.T) {
	db := storageQuotaDB(t)
	repo, asset := startLifecycleFixture(t, db)
	call := storageHTTP(t, db, repository.NewStorageQuotaRepository(db, false))
	path := fmt.Sprintf("/me/storage-lifecycle/%d", asset.ID)
	check := func(actor uint64, want int) {
		t.Helper()
		if response := call(http.MethodPost, path, actor, `{"action":"purge"}`); response.Code != want {
			t.Fatalf("purge as %d: want %d, got %d %s", actor, want, response.Code, response.Body)
		}
	}
	check(17, http.StatusConflict)
	setLifecycleDue(t, db, asset.ID, "expires_at")
	if err := repo.AdvanceDue(t.Context()); err != nil {
		t.Fatal(err)
	}
	check(23, http.StatusNotFound)
	policy, err := repo.Policy(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	policy.Mode = "recycle"
	if err := repo.SetPolicy(t.Context(), 42, policy); err != nil {
		t.Fatal(err)
	}
	check(17, http.StatusConflict)
	policy.Revision++
	policy.Mode = "manual"
	if err := repo.SetPolicy(t.Context(), 42, policy); err != nil {
		t.Fatal(err)
	}
	assertPersonalPurgeCapability(t, call(http.MethodGet, "/me/storage-lifecycle", 17, "").Body.Bytes(), true)
	if err := writeLifecycleCanvas(db, `{"assetId":"needs-review"}`); err != nil {
		t.Fatal(err)
	}
	assertPersonalPurgeCapability(t, call(http.MethodGet, "/me/storage-lifecycle", 17, "").Body.Bytes(), false)
	check(17, http.StatusConflict)
	assertLifecycleState(t, repo, asset.ID, "trashed")
	if err := db.Exec(`DELETE FROM canvas_projects WHERE user_id = 23`).Error; err != nil {
		t.Fatal(err)
	}
	check(17, http.StatusOK)
	check(17, http.StatusOK)
	assertLifecycleState(t, repo, asset.ID, "deleting")
	assertLifecycleUsage(t, db, asset.ByteSize)
}

func assertPersonalPurgeCapability(t *testing.T, body []byte, want bool) {
	t.Helper()
	var view struct {
		Data []struct {
			CanPurge bool `json:"can_purge"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &view); err != nil || len(view.Data) != 1 || view.Data[0].CanPurge != want {
		t.Fatalf("want can_purge=%t: %s, %v", want, body, err)
	}
}

func TestStorageLifecyclePermissionRoutes(t *testing.T) {
	db := storageQuotaDB(t)
	repo, asset := startLifecycleFixture(t, db)
	setLifecycleDue(t, db, asset.ID, "expires_at")
	if err := repo.AdvanceDue(t.Context()); err != nil {
		t.Fatal(err)
	}
	for id, role := range map[uint64]string{17: model.RoleUser, 23: model.RoleUser, 41: model.RoleAdmin, 42: model.RoleSuperAdmin} {
		user := model.User{BaseModel: model.BaseModel{ID: id}, Username: fmt.Sprintf("lifecycle-user-%d", id),
			Email: fmt.Sprintf("lifecycle%d@example.test", id), Role: role, Status: model.UserStatusActive}
		if err := db.Save(&user).Error; err != nil {
			t.Fatal(err)
		}
	}
	call := storageHTTP(t, db, repository.NewStorageQuotaRepository(db, false))
	admin := "/admin/storage-lifecycle"
	personal := fmt.Sprintf("/me/storage-lifecycle/%d", asset.ID)
	batch := fmt.Sprintf(`{"kind":"delete","ids":["%d"]}`, asset.ID)
	for _, example := range []struct {
		method, path, body string
		actor              uint64
		status             int
	}{
		{http.MethodGet, "/me/storage-lifecycle", "", 0, http.StatusUnauthorized},
		{http.MethodGet, admin + "/preview", "", 23, http.StatusForbidden},
		{http.MethodGet, admin + "/preview", "", 41, http.StatusOK},
		{http.MethodGet, admin + "/preview?limit=101", "", 41, http.StatusBadRequest},
		{http.MethodGet, admin + "/items?limit=-1", "", 41, http.StatusBadRequest},
		{http.MethodGet, admin + "/items?limit=20", "", 41, http.StatusOK},
		{http.MethodPut, admin + "/policy", `{}`, 41, http.StatusForbidden},
		{http.MethodPost, admin + "/batches", batch, 41, http.StatusForbidden},
		{http.MethodPost, admin + "/batches", batch, 42, http.StatusOK},
		{http.MethodPost, personal, `{"action":"restore"}`, 23, http.StatusNotFound},
		{http.MethodPost, personal, `{"action":"restore"}`, 41, http.StatusNotFound},
		{http.MethodPost, personal, `{"action":"restore"}`, 17, http.StatusOK},
	} {
		if response := call(example.method, example.path, example.actor, example.body); response.Code != example.status {
			t.Fatalf("%s %s as %d: want %d, got %d %s", example.method, example.path, example.actor, example.status, response.Code, response.Body)
		}
	}
	assertLifecycleState(t, repo, asset.ID, "restored")
	assertLifecycleUsage(t, db, asset.ByteSize)
}

func TestStorageLifecycleAdminPageSizeFollowsCursor(t *testing.T) {
	db := storageQuotaDB(t)
	_, first := startLifecycleFixture(t, db)
	if err := db.Model(&model.User{}).Where("id = ?", 23).Updates(map[string]any{
		"role": model.RoleAdmin, "status": model.UserStatusActive,
	}).Error; err != nil {
		t.Fatal(err)
	}
	second := model.Asset{UserID: first.UserID, StorageID: first.StorageID, StorageKey: "page-two.mp4", ByteSize: 8, Kind: first.Kind, Source: first.Source}
	if err := db.Create(&second).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`INSERT INTO storage_lifecycle_items
		(asset_id, user_id, storage_id, storage_key, byte_size, state, policy_revision)
		VALUES (?, ?, ?, ?, ?, 'notified', 1)`, second.ID, second.UserID, second.StorageID, second.StorageKey, second.ByteSize).Error; err != nil {
		t.Fatal(err)
	}
	call := storageHTTP(t, db, repository.NewStorageQuotaRepository(db, false))
	for _, endpoint := range []string{"preview", "items"} {
		path := "/admin/storage-lifecycle/" + endpoint + "?limit=1"
		for _, expected := range []uint64{second.ID, first.ID} {
			response := call(http.MethodGet, path, 23, "")
			var result struct {
				Data []model.StorageLifecycleItem `json:"data"`
			}
			if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil || response.Code != http.StatusOK ||
				len(result.Data) != 1 || result.Data[0].AssetID != expected {
				t.Fatalf("%s: want one row with asset %d, got %d %s: %v", path, expected, response.Code, response.Body, err)
			}
			path = fmt.Sprintf("/admin/storage-lifecycle/%s?limit=1&before=%d", endpoint, result.Data[0].AssetID)
		}
	}
}
