package repository_test

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/repository"
)

func TestStorageTrashFindsWorksAndPreviewsOnlyRecycledAssets(t *testing.T) {
	db := storageQuotaDB(t)
	asset := model.Asset{UserID: 17, StorageID: 1, StorageKey: "u17/trash.png", FileName: "临时画面.png", ByteSize: 42, Kind: "image", Source: "upload"}
	if err := db.Create(&asset).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.AssetLibraryItem{UserID: 17, AssetID: asset.ID, Name: "资产库里的画面"}).Error; err != nil {
		t.Fatal(err)
	}
	canvas := model.CanvasProject{UserID: 17, Title: "雨夜分镜", PayloadJSON: []byte(`{"nodes":[{"id":"first"}]}`)}
	if err := db.Create(&canvas).Error; err != nil {
		t.Fatal(err)
	}
	if err := repository.NewCanvasProjectRepository(db).Delete(t.Context(), 17, canvas.ID); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`UPDATE storage_cleanup_projects SET title=? WHERE project_id=?`, idcodec.Encode(canvas.ID), canvas.ID).Error; err != nil {
		t.Fatal(err)
	}
	lifecycle := repository.NewStorageLifecycleRepository(db)
	preview, err := lifecycle.PrepareCleanup(t.Context(), 17, "trash", []uint64{asset.ID})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := lifecycle.ConfirmCleanup(t.Context(), 17, preview.ID); err != nil {
		t.Fatal(err)
	}
	call := storageHTTP(t, db, repository.NewStorageQuotaRepository(db, false))
	trash := call(http.MethodGet, "/me/storage-cleanup/trash", 17, "")
	body := trash.Body.String()
	if trash.Code != http.StatusOK || !strings.Contains(body, `"total":2`) || !strings.Contains(body, `"purgeable_count":2`) ||
		!strings.Contains(body, `"title":"雨夜分镜"`) || !strings.Contains(body, `"content_count":1`) ||
		!strings.Contains(body, "资产库里的画面") || strings.Index(body, "资产库里的画面") >= strings.Index(body, "雨夜分镜") {
		t.Fatalf("unexpected trash: %d %s", trash.Code, body)
	}
	other := call(http.MethodGet, "/me/storage-cleanup/trash", 23, "")
	if other.Code != http.StatusOK || !strings.Contains(other.Body.String(), `"total":0`) {
		t.Fatalf("unexpected other owner's trash: %d %s", other.Code, other.Body)
	}
	batchPath := "/me/storage-cleanup/trash/previews"
	batch := call(http.MethodPost, batchPath, 17, `{"all":true}`)
	if batch.Code != http.StatusOK || !strings.Contains(batch.Body.String(), fmt.Sprintf(`"asset_id":"%d"`, asset.ID)) ||
		!strings.Contains(batch.Body.String(), `"all_clearable":true`) || !strings.Contains(batch.Body.String(), "雨夜分镜") ||
		!strings.Contains(batch.Body.String(), `"file_name":"资产库里的画面"`) {
		t.Fatalf("unexpected preview: %d %s", batch.Code, batch.Body)
	}
	if err := lifecycle.Transition(t.Context(), 17, 17, asset.ID, 0, "restore"); err != nil {
		t.Fatal(err)
	}
	active := call(http.MethodPost, batchPath, 17, fmt.Sprintf(`{"ids":["%d"]}`, asset.ID))
	if active.Code != http.StatusConflict {
		t.Fatalf("active asset accepted: %d %s", active.Code, active.Body)
	}
}

func TestStorageTrashClearFreezesWorksAndForbidsRestoreAfterConfirm(t *testing.T) {
	db := storageQuotaDB(t)
	canvasRepo := repository.NewCanvasProjectRepository(db)
	createTrash := func(title string) uint64 {
		t.Helper()
		canvas := model.CanvasProject{UserID: 17, Title: title, PayloadJSON: []byte(`{}`)}
		if err := db.Create(&canvas).Error; err != nil {
			t.Fatal(err)
		}
		if err := canvasRepo.Delete(t.Context(), 17, canvas.ID); err != nil {
			t.Fatal(err)
		}
		return canvas.ID
	}
	first := createTrash("核对过的画布")
	lifecycle := repository.NewStorageLifecycleRepository(db)
	preview, err := lifecycle.PrepareTrashPurge(t.Context(), 17, nil, true)
	if err != nil {
		t.Fatal(err)
	}
	second := createTrash("稍后删除的画布")
	for range 2 {
		if count, err := lifecycle.ConfirmCleanup(t.Context(), 17, preview.ID); count != 1 || err != nil {
			t.Fatalf("confirm: %d %v", count, err)
		}
	}
	if err := lifecycle.RestoreCleanupProject(t.Context(), 17, first, "canvas"); err == nil {
		t.Fatal("permanently deleted work was restored")
	}
	if err := lifecycle.RestoreCleanupProject(t.Context(), 17, second, "canvas"); err != nil {
		t.Fatalf("work added after review was included: %v", err)
	}
	receipt, err := lifecycle.StorageTrashReceipt(t.Context(), 17, preview.ID)
	if receipt.Total != 1 || receipt.ReleasedBytes != 0 || err != nil {
		t.Fatalf("work-only receipt: %+v %v", receipt, err)
	}
}
