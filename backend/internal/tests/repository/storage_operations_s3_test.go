package repository_test

import (
	"io"
	"net/http"
	"os"
	"strings"
	"sync"
	"testing"

	"gorm.io/gorm"

	"video-canvas/internal/config"
	"video-canvas/internal/model"
	"video-canvas/internal/provider"
	"video-canvas/internal/repository"
	"video-canvas/internal/service"
	"video-canvas/internal/storage"
)

func TestStorageOperationsS3SwitchRollbackAcrossRegistries(t *testing.T) {
	endpoint := os.Getenv("TEST_STORAGE_S3_ENDPOINT")
	if endpoint == "" {
		t.Skip("未设置 TEST_STORAGE_S3_ENDPOINT")
	}
	db := storageQuotaDB(t)
	ctx := t.Context()
	repo := repository.NewStorageConfigRepository(db)
	secrets := service.NewAIConfigService(repository.NewAIConfigRepository(db), nil, nil, "temporary test encryption key")
	first := addOperationsS3Bucket(t, repo, secrets, endpoint, 2)
	second := addOperationsS3Bucket(t, repo, secrets, endpoint, 3)
	if err := repo.SetDefault(ctx, first.ID); err != nil {
		t.Fatal(err)
	}
	opsA, assetsA, storesA := newOperationsInstance(db, secrets)
	opsB, assetsB, storesB := newOperationsInstance(db, secrets)
	assertOperationsDefaults(t, first.ID, storesA, storesB)
	payload := []byte("in-flight browser upload\n")
	intent, err := assetsA.CreateUploadIntent(ctx, 17, service.UploadIntentInput{FileName: "test.txt", Size: int64(len(payload)), MimeType: "text/plain"})
	if err != nil || intent.Mode != "direct" {
		t.Fatalf("direct upload intent: %+v, %v", intent, err)
	}
	insertOperationsTask(t, db, 101)
	switchOperationsConcurrently(t, opsA, opsB, second.ID)
	assertOperationsDefaults(t, second.ID, storesA, storesB)
	if err := opsB.RetireBucket(ctx, 17, first.ID, first.Version, "restore-test"); err == nil {
		t.Fatal("retired bucket while upload and generation were pending")
	}
	postQuotaS3Upload(t, intent, payload)
	upload, err := assetsB.CompleteUpload(ctx, 17, intent.IntentID)
	if err != nil {
		t.Fatalf("upload completion: %+v, %v", upload, err)
	}
	var registered model.Asset
	if err := db.First(&registered, upload.ID).Error; err != nil || registered.StorageID != first.ID {
		t.Fatalf("registered upload bucket %d: %v", registered.StorageID, err)
	}
	insertOperationsTask(t, db, 102)
	revision := int64(1)
	rollback, err := opsB.PreviewSwitch(ctx, 23, first.ID, true, &revision)
	if err != nil || !rollback.Allowed {
		t.Fatalf("rollback preview failed: %v", err)
	}
	if result, err := opsA.ConfirmSwitch(ctx, 23, rollback.Token); err != nil || result.Revision != 2 || result.TargetID != first.ID {
		t.Fatalf("rollback: %+v, %v", result, err)
	}
	assertOperationsDefaults(t, first.ID, storesA, storesB)
	assertOperationsTaskRead(t, assetsB, 101, first.ID)
	assertOperationsTaskRead(t, assetsA, 102, second.ID)
	if err := opsB.RetireBucket(ctx, 17, second.ID, second.Version, "restore-test"); err == nil {
		t.Fatal("retired bucket still holding material created before rollback")
	}
	var audits int64
	if err := db.Model(&model.AIAuditLog{}).Where("action = ?", model.AuditStorageDefault).Count(&audits).Error; err != nil || audits != 2 {
		t.Fatalf("expected exactly two switch audits: %d, %v", audits, err)
	}
}

func TestStorageOperationsS3SwitchUsesPreflightLocationAcrossRegistries(t *testing.T) {
	endpoint := os.Getenv("TEST_STORAGE_S3_ENDPOINT")
	if endpoint == "" {
		t.Skip("未设置 TEST_STORAGE_S3_ENDPOINT")
	}
	db := storageQuotaDB(t)
	ctx := t.Context()
	repo := repository.NewStorageConfigRepository(db)
	secrets := service.NewAIConfigService(repository.NewAIConfigRepository(db), nil, nil, "temporary test encryption key")
	target := addOperationsS3Bucket(t, repo, secrets, endpoint, 2)
	if err := repo.SetDefault(ctx, 1); err != nil {
		t.Fatal(err)
	}
	opsA, _, _ := newOperationsInstance(db, secrets)
	_, _, storesB := newOperationsInstance(db, secrets)
	old, err := storesB.Get(ctx, target.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := repo.Update(ctx, target.ID, target.Version, map[string]any{"path_prefix": "preflight"}); err != nil {
		t.Fatal(err)
	}
	preview := previewOperationsSwitch(t, opsA, 17, target.ID, false)
	if _, err := opsA.ConfirmSwitch(ctx, 17, preview.Token); err != nil {
		t.Fatal(err)
	}
	current, err := storesB.Default(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if current.Version != preview.TargetVersion || current.Spec.PathPrefix != "preflight" {
		t.Fatalf("instance B resolved version %d, prefix %q, expected version %d and checked prefix", current.Version, current.Spec.PathPrefix, preview.TargetVersion)
	}
	if old.Spec.PathPrefix != "" {
		t.Fatal("the in-flight handle was mutated")
	}
	const key = "confirmed-write.txt"
	if err := current.Storage.Put(ctx, key, strings.NewReader("ok"), 2, "text/plain"); err != nil {
		t.Fatal(err)
	}
	if _, err := current.Storage.(storage.Statter).Stat(ctx, key); err != nil {
		t.Fatal(err)
	}
	if _, err := old.Storage.(storage.Statter).Stat(ctx, key); err == nil {
		t.Fatal("post-switch object was written under the stale prefix")
	}
}

func addOperationsS3Bucket(t *testing.T, repo *repository.StorageConfigRepository, secrets *service.AIConfigService, endpoint string, id uint64) model.StorageConfig {
	t.Helper()
	spec := newTestS3Bucket(t, endpoint)
	row := model.StorageConfig{ID: id, Name: spec.Bucket, Bucket: spec.Bucket, Provider: spec.Provider,
		Endpoint: spec.Endpoint, Region: spec.Region, AccessKeyID: spec.AccessKey, Addressing: spec.Addressing, DirectUpload: true, UseSSL: spec.UseSSL}
	if err := repo.Create(t.Context(), &row); err != nil {
		t.Fatal(err)
	}
	if saved, err := repo.GetByID(t.Context(), row.ID); err != nil || saved.UseSSL != spec.UseSSL {
		t.Fatalf("repository did not preserve the selected TLS setting: %v", err)
	}
	if err := secrets.SetSecret(t.Context(), model.StorageSecretName(row.ID), spec.SecretKey, 17); err != nil {
		t.Fatal(err)
	}
	return row
}

func newOperationsInstance(db *gorm.DB, secrets service.StorageSecrets) (*service.StorageConfigService, *service.AssetService, *storage.Registry) {
	ops := service.NewStorageConfigService(repository.NewStorageConfigRepository(db), secrets, nil, nil, config.Storage{})
	stores := storage.NewRegistry(ops, 0)
	stores.UseAuthoritativeConfig(ops.ConfigVersion)
	ops.SetInvalidator(stores)
	assets := service.NewAssetService(repository.NewAssetRepository(db), stores, config.Storage{})
	quota := repository.NewStorageQuotaRepository(db, true)
	assets.SetUploadIntents(repository.NewQuotaUploadIntentRepository(db, quota))
	return ops, assets, stores
}

func assertOperationsDefaults(t *testing.T, id uint64, stores ...*storage.Registry) {
	t.Helper()
	for _, registry := range stores {
		if handle, err := registry.Default(t.Context()); err != nil || handle.ID != id {
			t.Fatalf("wanted default bucket %d, got %+v, %v", id, handle, err)
		}
	}
}

func previewOperationsSwitch(t *testing.T, ops *service.StorageConfigService, actor, target uint64, rollback bool) *service.StorageSwitchPreview {
	t.Helper()
	preview, err := ops.PreviewSwitch(t.Context(), actor, target, rollback, nil)
	if err != nil || !preview.Allowed || preview.Token == "" {
		t.Fatalf("preview: %+v, %v", preview, err)
	}
	return preview
}

func switchOperationsConcurrently(t *testing.T, first, second *service.StorageConfigService, target uint64) {
	t.Helper()
	previews := []*service.StorageSwitchPreview{previewOperationsSwitch(t, first, 17, target, false), previewOperationsSwitch(t, second, 23, target, false)}
	if _, err := first.ConfirmSwitch(t.Context(), 23, previews[0].Token); err == nil {
		t.Fatal("another admin confirmed a preview")
	}
	var group sync.WaitGroup
	confirmed := make(chan *model.StorageSwitch, len(previews))
	for index, ops := range []*service.StorageConfigService{first, second} {
		group.Go(func() {
			actor := []uint64{17, 23}[index]
			if result, err := ops.ConfirmSwitch(t.Context(), actor, previews[index].Token); err == nil {
				confirmed <- result
			}
		})
	}
	group.Wait()
	if len(confirmed) != 1 {
		t.Fatalf("expected one confirmed switch, got %d", len(confirmed))
	}
	winner := <-confirmed
	if replay, err := second.ConfirmSwitch(t.Context(), winner.ActorID, winner.Token); err != nil || replay.Revision != 1 {
		t.Fatalf("confirmation replay: %+v, %v", replay, err)
	}
}

func insertOperationsTask(t *testing.T, db *gorm.DB, id uint64) {
	t.Helper()
	task := model.GenerationTask{ID: id, UserID: 17, Kind: model.KindImage, Status: "queued", InputJSON: []byte(`{}`), ConfigSnapshot: []byte(`{}`)}
	if err := db.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
}

func assertOperationsTaskRead(t *testing.T, assets *service.AssetService, taskID, bucketID uint64) {
	t.Helper()
	const payload = "\x89PNG\r\n\x1a\n"
	asset, _, err := assets.SaveGenerated(t.Context(), provider.SaveGeneratedInput{
		UserID: 17, TaskID: taskID, Kind: "image", OutputKey: "image:0", Body: strings.NewReader(payload),
	})
	if err != nil || asset.StorageID != bucketID {
		t.Fatalf("generated asset for %d: %+v, %v", taskID, asset, err)
	}
	target, err := assets.ResolveFile(t.Context(), asset.StorageKey)
	if err != nil || target.RedirectURL == "" {
		t.Fatalf("resolve asset: %v", err)
	}
	request, err := http.NewRequestWithContext(t.Context(), http.MethodGet, target.RedirectURL, nil)
	if err != nil {
		t.Fatal("failed to build request for signed object")
	}
	request.Header.Set("Range", "bytes=0-3")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal("failed to fetch signed object")
	}
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if err != nil || response.StatusCode != http.StatusPartialContent || string(body) != payload[:4] {
		t.Fatalf("historical asset range response: %d, %v", response.StatusCode, err)
	}
}
