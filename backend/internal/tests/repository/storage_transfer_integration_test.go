package repository_test

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"

	"gorm.io/datatypes"
	"gorm.io/gorm"

	"video-canvas/internal/canvasdoc"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/repository"
	"video-canvas/internal/service"
	"video-canvas/internal/storage"
)

func TestStorageTransferOnlyUsesAvailableSources(t *testing.T) {
	db := storageQuotaDB(t)
	asset := model.Asset{UserID: 17, StorageID: 1, StorageKey: "u17/lifecycle-image.png", Kind: "image",
		ByteSize: 8, Sha256: fmt.Sprintf("%x", sha256.Sum256([]byte("original")))}
	if err := db.Create(&asset).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`INSERT INTO storage_lifecycle_items (asset_id,user_id,storage_id,storage_key,byte_size,state,policy_revision)
		VALUES (?,?,?,?,?,'trashed',1)`, asset.ID, asset.UserID, asset.StorageID, asset.StorageKey, asset.ByteSize).Error; err != nil {
		t.Fatal(err)
	}
	assets := repository.NewAssetRepository(db)
	assets.EnableLifecycleHistory()
	for _, state := range []string{"trashed", "deleting", "deleted", "restored"} {
		if err := db.Exec("UPDATE storage_lifecycle_items SET state = ? WHERE asset_id = ?", state, asset.ID).Error; err != nil {
			t.Fatal(err)
		}
		rows, err := assets.FindBySha256(t.Context(), asset.Sha256, asset.ByteSize)
		if err != nil || (len(rows) == 1) != (state == "restored") {
			t.Fatalf("%s: expected only available copy sources, got %d candidates, %v", state, len(rows), err)
		}
	}
}

func TestStorageTransferCanvasImportEnforcesCumulativeQuota(t *testing.T) {
	db := storageQuotaDB(t)
	assets, local, quota := storageTransferAssets(t, db)
	first := putStorageTransferAsset(t, db, local, "first.png", "abcd")
	second := putStorageTransferAsset(t, db, local, "second.png", "efgh")
	project := model.CanvasProject{UserID: 17, Revision: 1, Title: "source", PayloadJSON: datatypes.JSON(fmt.Sprintf(
		`{"nodes":[{"id":"first","type":"canvas","data":{"kind":"image","assetId":"%d"}},{"id":"second","type":"canvas","data":{"kind":"image","assetId":"%d"}}],"edges":[]}`, first.ID, second.ID))}
	if err := db.Create(&project).Error; err != nil {
		t.Fatal(err)
	}
	transfer := service.NewCanvasTransferService(service.CanvasTransferDeps{Canvases: repository.NewCanvasProjectRepository(db),
		Assets: assets, Tx: repository.NewCanvasTransferRepository(db), Limits: canvasdoc.DefaultLimits()})
	exported, err := transfer.Export(t.Context(), 17, project.ID)
	if err != nil {
		t.Fatal(err)
	}
	document, err := json.Marshal(exported.Document)
	if err != nil {
		t.Fatal(err)
	}
	setStorageTransferLimit(t, db, 7)
	var business *errcode.Error
	if result, err := transfer.Import(t.Context(), 23, document); result != nil || !errors.As(err, &business) || business.Code != errcode.ErrStorageQuotaExceeded.Code {
		t.Fatalf("expected quota rejection for both copies, got %+v, %v", result, err)
	}
	assertFailedStorageTransfer(t, db, assets, quota, &model.CanvasProject{}, 4)
	setStorageTransferLimit(t, db, 8)
	result, err := transfer.Import(t.Context(), 23, document)
	if err != nil || result.Report.Assets.Copied != 2 || len(result.Report.Assets.Missing) != 0 {
		t.Fatalf("expected a complete import at the exact limit, got %+v, %v", result, err)
	}
	assertStorageTransferUsage(t, quota, 8, 2)
}

func TestStorageTransferDramaEnforcesRecipientQuota(t *testing.T) {
	db := storageQuotaDB(t)
	assets, local, quota := storageTransferAssets(t, db)
	content := putStorageTransferAsset(t, db, local, "scene.png", "frame")
	for owner, email := range map[uint64]string{17: "sender@example.test", 23: "recipient@example.test"} {
		if err := db.Model(&model.User{}).Where("id = ?", owner).Updates(map[string]any{"email": email, "status": model.UserStatusActive}).Error; err != nil {
			t.Fatal(err)
		}
	}
	project := seedStorageTransferDrama(t, db, content.ID)
	shares := repository.NewDramaShareRepository(db)
	delivery := service.NewDramaShareService(shares, assets)
	request := model.DramaShareReq{Mode: "transfer", RequestKey: "transfer-with-quota", Email: "recipient@example.test"}
	setStorageTransferLimit(t, db, 4)
	var business *errcode.Error
	if err := delivery.Share(t.Context(), 17, project, request); !errors.As(err, &business) || business.Code != errcode.ErrProjectStorageQuotaExceeded.Code || business.Data != nil {
		t.Fatalf("expected a recipient capacity error, got %v", err)
	}
	assertFailedStorageTransfer(t, db, assets, quota, &model.DramaProject{}, 0)
	if _, err := shares.Snapshot(t.Context(), 17, project, false); err != nil {
		t.Fatalf("original drama must remain readable: %v", err)
	}
	setStorageTransferLimit(t, db, 5)
	for range 2 {
		if err := delivery.Share(t.Context(), 17, project, request); err != nil {
			t.Fatal(err)
		}
	}
	assertStorageTransferUsage(t, quota, 5, 1)
}

func storageTransferAssets(t *testing.T, db *gorm.DB) (*service.AssetService, *storage.LocalStorage, *repository.StorageQuotaRepository) {
	t.Helper()
	quota := repository.NewStorageQuotaRepository(db, true)
	assets, local := quotaLocalAssetService(t, db, quota)
	return assets, local, quota
}

func putStorageTransferAsset(t *testing.T, db *gorm.DB, local *storage.LocalStorage, name, content string) model.Asset {
	t.Helper()
	asset := model.Asset{UserID: 17, StorageID: 1, StorageKey: "u17/" + name, Kind: "image", Source: model.AssetSourceUpload,
		FileName: name, MimeType: "image/png", ByteSize: int64(len(content)), Sha256: fmt.Sprintf("%x", sha256.Sum256([]byte(content)))}
	if err := db.Create(&asset).Error; err != nil {
		t.Fatal(err)
	}
	if err := local.Put(t.Context(), asset.StorageKey, strings.NewReader(content), asset.ByteSize, asset.MimeType); err != nil {
		t.Fatal(err)
	}
	return asset
}

func seedStorageTransferDrama(t *testing.T, db *gorm.DB, asset uint64) uint64 {
	t.Helper()
	project := model.DramaProject{UserID: 17, Title: "source drama"}
	if err := db.Create(&project).Error; err != nil {
		t.Fatal(err)
	}
	canvas := model.CanvasProject{UserID: 17, DramaID: &project.ID, Title: project.Title, Revision: 1,
		PayloadJSON: datatypes.JSON(fmt.Sprintf(`{"nodes":[{"id":"scene","type":"canvas","data":{"kind":"image","assetId":"%d"}}],"edges":[]}`, asset))}
	if err := db.Create(&canvas).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&project).Update("canvas_project_id", canvas.ID).Error; err != nil {
		t.Fatal(err)
	}
	return project.ID
}

func setStorageTransferLimit(t *testing.T, db *gorm.DB, limit int64) {
	t.Helper()
	if err := db.Exec("UPDATE storage_quota_policies SET default_bytes = ?", limit).Error; err != nil {
		t.Fatal(err)
	}
}

func assertFailedStorageTransfer(t *testing.T, db *gorm.DB, assets *service.AssetService, quota *repository.StorageQuotaRepository, project any, pending int64) {
	t.Helper()
	var count int64
	if err := db.Model(project).Where("user_id = ?", 23).Count(&count).Error; err != nil || count != 0 {
		t.Fatalf("failed transfer created a recipient project: %d, %v", count, err)
	}
	usage, err := quota.Snapshot(t.Context(), 23)
	if err != nil || usage.UsedBytes != 0 || usage.AssetCount != 0 || usage.ReservedBytes != pending {
		t.Fatalf("failed transfer must charge only pending cleanup bytes: %+v, %v", usage, err)
	}
	if err := db.Exec(`UPDATE storage_quota_writes SET cleanup_after = clock_timestamp()
		WHERE user_id = 23 AND cleanup_after < clock_timestamp() + interval '6 minutes'`).Error; err != nil {
		t.Fatal(err)
	}
	if err := assets.CleanupQuotaWrites(t.Context(), 10); err != nil {
		t.Fatal(err)
	}
	assertStorageTransferUsage(t, quota, 0, 0)
}

func assertStorageTransferUsage(t *testing.T, quota *repository.StorageQuotaRepository, used, count int64) {
	t.Helper()
	usage, err := quota.Snapshot(t.Context(), 23)
	if err != nil || usage.UsedBytes != used || usage.AssetCount != count || usage.ReservedBytes != 0 {
		t.Fatalf("recipient usage: %+v, %v, expected %d bytes in %d assets", usage, err, used, count)
	}
}
