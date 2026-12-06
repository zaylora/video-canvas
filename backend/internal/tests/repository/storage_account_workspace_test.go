package repository_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/repository"
)

func TestAdminStorageWorkspaceMaterials(t *testing.T) {
	db := storageQuotaDB(t)
	if err := db.Model(&model.User{}).Where("id = ?", 17).Update("role", model.RoleAdmin).Error; err != nil {
		t.Fatal(err)
	}
	for index := range 22 {
		insertUsageAsset(t, db, model.Asset{UserID: 23, StorageID: 1, StorageKey: fmt.Sprintf("private/key/%d", index), Kind: "video", Source: "upload", FileName: "private.mp4", ByteSize: 100})
	}
	insertUsageAsset(t, db, model.Asset{UserID: 17, StorageID: 1, StorageKey: "other-key", Kind: "video", Source: "upload", ByteSize: 999})
	call := storageHTTP(t, db, repository.NewStorageQuotaRepository(db, false))
	const endpoint = "/admin/users/23/storage/materials?kind=video&source=upload"
	first := call(http.MethodGet, endpoint, 17, "")
	var page struct {
		Data struct {
			Items []struct {
				AssetID string `json:"asset_id"`
				Size    string `json:"byte_size"`
				Bucket  string `json:"storage_name"`
			}
			HasMore bool `json:"has_more"`
		}
	}
	if err := json.Unmarshal(first.Body.Bytes(), &page); err != nil {
		t.Fatal(err)
	}
	if first.Code != http.StatusOK || len(page.Data.Items) != 20 || !page.Data.HasMore {
		t.Fatalf("first page: %d %s", first.Code, first.Body)
	}
	last := page.Data.Items[19]
	for _, row := range page.Data.Items {
		if row.AssetID == "" || row.Size != "100" || row.Bucket != "local-test" {
			t.Fatalf("unexpected row: %+v", row)
		}
	}
	if body := first.Body.String(); strings.Contains(body, "private") || strings.Contains(body, "storage_key") || strings.Contains(body, "file_name") {
		t.Fatalf("private metadata returned: %s", body)
	}
	second := call(http.MethodGet, endpoint+"&before_bytes=100&before_id="+last.AssetID, 17, "")
	if err := json.Unmarshal(second.Body.Bytes(), &page); err != nil || second.Code != http.StatusOK || len(page.Data.Items) != 2 || page.Data.HasMore || page.Data.Items[0].AssetID == last.AssetID {
		t.Fatalf("second page: %d %s (%v)", second.Code, second.Body, err)
	}
	if denied := call(http.MethodGet, endpoint, 23, ""); denied.Code != http.StatusForbidden {
		t.Fatalf("regular user still has access: %d", denied.Code)
	}
}

func TestAdminStorageWorkspaceCleanupFiltersOwner(t *testing.T) {
	db := storageQuotaDB(t)
	if err := db.Model(&model.User{}).Where("id = ?", 17).Update("role", model.RoleAdmin).Error; err != nil {
		t.Fatal(err)
	}
	for _, row := range []model.StorageLifecycleItem{
		{AssetID: 90, UserID: 23, StorageID: 1, StorageKey: "owner", State: "deleted", ByteSize: 25},
		{AssetID: 91, UserID: 17, StorageID: 1, StorageKey: "other", State: "deleted", ByteSize: 88},
	} {
		if err := db.Exec(`INSERT INTO storage_lifecycle_items(asset_id,user_id,storage_id,storage_key,state,byte_size,policy_revision)
			VALUES (?,?,?,?,?,?,1)`, row.AssetID, row.UserID, row.StorageID, row.StorageKey, row.State, row.ByteSize).Error; err != nil {
			t.Fatal(err)
		}
	}
	call := storageHTTP(t, db, repository.NewStorageQuotaRepository(db, false))
	for _, route := range []struct{ path, want, absent string }{
		{"/items?state=deleted&user_id=23", `"asset_id":"90"`, `"asset_id":"91"`},
		{"/stats?user_id=23", `"released_bytes":"25"`, `"released_bytes":"113"`},
	} {
		result := call(http.MethodGet, "/admin/storage-lifecycle"+route.path, 17, "")
		if result.Code != http.StatusOK || !strings.Contains(result.Body.String(), route.want) || strings.Contains(result.Body.String(), route.absent) {
			t.Errorf("%s: %d %s", route.path, result.Code, result.Body)
		}
	}
}

func TestAdminStorageWorkspacePaginatesUnknownSizes(t *testing.T) {
	db := storageQuotaDB(t)
	if err := db.Model(&model.User{}).Where("id = ?", 17).Update("role", model.RoleAdmin).Error; err != nil {
		t.Fatal(err)
	}
	for index := range 21 {
		insertUsageAsset(t, db, model.Asset{UserID: 23, StorageID: 1, StorageKey: fmt.Sprintf("legacy/%d", index), Kind: "video", Source: "upload"})
	}
	call := storageHTTP(t, db, repository.NewStorageQuotaRepository(db, false))
	const endpoint = "/admin/users/23/storage/materials?state=protected"
	first := call(http.MethodGet, endpoint, 17, "")
	var page struct {
		Data model.AccountStorageMaterialPage
	}
	if err := json.Unmarshal(first.Body.Bytes(), &page); err != nil || first.Code != http.StatusOK || len(page.Data.Items) != 20 || !page.Data.HasMore {
		t.Fatalf("first page: %d %s (%v)", first.Code, first.Body, err)
	}
	last := page.Data.Items[19]
	second := call(http.MethodGet, fmt.Sprintf("%s&before_bytes=0&before_id=%d", endpoint, last.AssetID), 17, "")
	if err := json.Unmarshal(second.Body.Bytes(), &page); err != nil || second.Code != http.StatusOK || len(page.Data.Items) != 1 || page.Data.HasMore || page.Data.Items[0].AssetID >= last.AssetID {
		t.Fatalf("second page: %d %s (%v)", second.Code, second.Body, err)
	}
	for _, params := range []string{"&before_id=1", "&before_bytes=0"} {
		if response := call(http.MethodGet, endpoint+params, 17, ""); response.Code != http.StatusBadRequest {
			t.Errorf("incomplete cursor %s: %d", params, response.Code)
		}
	}
}

func TestAdminStorageWorkspaceQuotaConfirmationRejectsStalePolicy(t *testing.T) {
	db := storageQuotaDB(t)
	if err := db.Model(&model.User{}).Where("id = ?", 17).Update("role", model.RoleAdmin).Error; err != nil {
		t.Fatal(err)
	}
	call := storageHTTP(t, db, repository.NewStorageQuotaRepository(db, false))
	const endpoint = "/admin/users/23/storage"
	var account struct{ Data model.StorageQuotaAccount }
	initial := call(http.MethodGet, endpoint, 17, "")
	if err := json.Unmarshal(initial.Body.Bytes(), &account); err != nil || initial.Code != http.StatusOK || account.Data.Quota.PolicyID == 0 {
		t.Fatalf("read quota: %d %s (%v)", initial.Code, initial.Body, err)
	}
	for _, scenario := range []struct {
		policy uint64
		status int
	}{{account.Data.Quota.PolicyID + 1, http.StatusConflict}, {account.Data.Quota.PolicyID, http.StatusOK}} {
		body := fmt.Sprintf(`{"revision":%d,"expected_policy_id":%d,"override_bytes":"42","grant_bytes":"0","reason":"确认配额变更"}`, account.Data.Entitlement.Revision, scenario.policy)
		if response := call(http.MethodPut, endpoint, 17, body); response.Code != scenario.status {
			t.Errorf("policy %d: %d %s", scenario.policy, response.Code, response.Body)
		}
	}
}
