package repository_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"video-canvas/internal/config"
	"video-canvas/internal/model"
	"video-canvas/internal/provider"
	"video-canvas/internal/repository"
	"video-canvas/internal/service"
	"video-canvas/internal/storage"
)

func TestStorageOperationsPinsGenerationAcrossSwitchAndRollback(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	repo := repository.NewStorageConfigRepository(db)
	if err := repo.Create(ctx, &model.StorageConfig{ID: 2, Name: "second-bucket", Provider: "local"}); err != nil {
		t.Fatal(err)
	}
	for _, entry := range []struct{ target, task uint64 }{{1, 101}, {2, 102}, {1, 103}} {
		if err := repo.SetDefault(ctx, entry.target); err != nil {
			t.Fatal(err)
		}
		task := model.GenerationTask{ID: entry.task, UserID: 17, Kind: model.KindImage, Status: "queued", InputJSON: []byte(`{}`), ConfigSnapshot: []byte(`{}`)}
		if err := db.Create(&task).Error; err != nil {
			t.Fatal(err)
		}
	}
	stores := operationTestStores{stores: make(map[uint64]*storage.LocalStorage), current: 1}
	for _, id := range []uint64{1, 2} {
		local, err := storage.NewLocal(config.LocalStorage{Dir: t.TempDir()})
		if err != nil {
			t.Fatal(err)
		}
		stores.stores[id] = local
	}
	for _, entry := range []struct{ task, expected uint64 }{{101, 1}, {102, 2}, {103, 1}} {
		assets := service.NewAssetService(repository.NewAssetRepository(db), stores, config.Storage{})
		asset, _, err := assets.SaveGenerated(ctx, provider.SaveGeneratedInput{
			UserID: 17, TaskID: entry.task, Kind: "image", OutputKey: "image:0", Body: strings.NewReader("\x89PNG\r\n\x1a\n"),
		})
		if err != nil || asset.StorageID != entry.expected {
			t.Fatalf("task %d must retain bucket %d, got %+v, %v", entry.task, entry.expected, asset, err)
		}
		if _, err := stores.stores[entry.expected].Stat(ctx, asset.StorageKey); err != nil {
			t.Fatal(err)
		}
	}
}

func TestStorageOperationsAvatarBlocksRemoval(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	repo := repository.NewStorageConfigRepository(db)
	repo.EnableQuotaReferences()
	if err := db.Model(&model.User{}).Where("id = ?", 17).Update("avatar_storage_id", 1).Error; err != nil {
		t.Fatal(err)
	}
	if err := repo.Delete(ctx, 1, time.Now()); !errors.Is(err, repository.ErrInUse) {
		t.Fatalf("avatar reference must block removal, got %v", err)
	}
}

func TestStorageOperationsRejectsPreviewAfterNewFailedProbe(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	repo := repository.NewStorageConfigRepository(db)
	if err := repo.SetDefault(ctx, 1); err != nil {
		t.Fatal(err)
	}
	target := model.StorageConfig{ID: 2, Name: "second-bucket", Provider: "local", Builtin: true}
	if err := repo.Create(ctx, &target); err != nil {
		t.Fatal(err)
	}
	ops := service.NewStorageConfigService(repo, nil, nil, nil, config.Storage{Local: config.LocalStorage{Dir: t.TempDir()}})
	preview, err := ops.PreviewSwitch(ctx, 17, target.ID, false, nil)
	if err != nil || !preview.Allowed {
		t.Fatalf("preview: %+v, %v", preview, err)
	}
	if err := repo.SaveStorageHealth(ctx, &model.StorageHealthCheck{StorageID: target.ID, Version: target.Version,
		CheckedAt: preview.CheckedAt.Add(time.Microsecond), Result: []byte(`{"ok":false}`)}); err != nil {
		t.Fatal(err)
	}
	if _, err := ops.ConfirmSwitch(ctx, 17, preview.Token); err == nil {
		t.Fatal("confirmation accepted after the target's latest probe failed")
	}
	if row, err := repo.GetDefault(ctx); err != nil || row.ID != 1 {
		t.Fatalf("original default changed: %+v, %v", row, err)
	}
}

func TestStorageOperationsSlowPreflightCannotOverwriteLaterFailure(t *testing.T) {
	db := storageQuotaDB(t)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	repo := repository.NewStorageConfigRepository(db)
	if err := repo.SetDefault(ctx, 1); err != nil {
		t.Fatal(err)
	}
	target := model.StorageConfig{ID: 2, Name: "concurrent-probe", Provider: "s3", Bucket: "probe-test", AccessKeyID: "fixture"}
	if err := repo.Create(ctx, &target); err != nil {
		t.Fatal(err)
	}
	secrets := service.NewAIConfigService(repository.NewAIConfigRepository(db), nil, nil, "storage review test encryption key")
	if err := secrets.SetSecret(ctx, model.StorageSecretName(target.ID), "fixture-secret", 17); err != nil {
		t.Fatal(err)
	}
	started, finish := make(chan struct{}), make(chan struct{})
	slow := operationProbeFunc(func(ctx context.Context, _ storage.Spec) (storage.ProbeResult, error) {
		close(started)
		select {
		case <-finish:
			return storage.ProbeResult{OK: true}, nil
		case <-ctx.Done():
			return storage.ProbeResult{}, ctx.Err()
		}
	})
	failing := operationProbeFunc(func(context.Context, storage.Spec) (storage.ProbeResult, error) {
		return storage.ProbeResult{OK: false}, nil
	})
	first := service.NewStorageConfigService(repo, secrets, nil, slow, config.Storage{})
	second := service.NewStorageConfigService(repo, secrets, nil, failing, config.Storage{})
	completed := make(chan error, 1)
	go func() {
		preview, err := first.PreviewSwitch(ctx, 17, target.ID, false, nil)
		if err == nil && preview.Allowed {
			_, err = first.ConfirmSwitch(ctx, 17, preview.Token)
		}
		completed <- err
	}()
	select {
	case <-started:
	case err := <-completed:
		t.Fatalf("preflight failed before its probe: %v", err)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	if result, err := second.Check(ctx, 17, target.ID); err != nil || result.OK {
		t.Fatalf("later check did not report failure: %+v, %v", result, err)
	}
	close(finish)
	if err := awaitLifecycle(t, completed); err == nil {
		t.Fatal("switch confirmed after a later check failed")
	}
	if row, err := repo.GetDefault(ctx); err != nil || row.ID != 1 {
		t.Fatalf("default storage changed after failed check: %+v, %v", row, err)
	}
}

type operationProbeFunc func(context.Context, storage.Spec) (storage.ProbeResult, error)

func (probe operationProbeFunc) Probe(ctx context.Context, spec storage.Spec) (storage.ProbeResult, error) {
	return probe(ctx, spec)
}

func TestStorageOperationsRejectsStaleRollbackTarget(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	repo := repository.NewStorageConfigRepository(db)
	if err := repo.SetDefault(ctx, 1); err != nil {
		t.Fatal(err)
	}
	ops := service.NewStorageConfigService(repo, nil, nil, nil, config.Storage{Local: config.LocalStorage{Dir: t.TempDir()}})
	for _, row := range []model.StorageConfig{{ID: 2, Name: "bucket-b", Provider: "local", Builtin: true}, {ID: 3, Name: "bucket-c", Provider: "local", Builtin: true}} {
		if err := repo.Create(ctx, &row); err != nil {
			t.Fatal(err)
		}
		preview := previewOperationsSwitch(t, ops, 17, row.ID, false)
		if _, err := ops.ConfirmSwitch(ctx, 17, preview.Token); err != nil {
			t.Fatal(err)
		}
	}
	stale := int64(1)
	if preview, err := ops.PreviewSwitch(ctx, 23, 1, true, &stale); preview != nil || err == nil {
		t.Fatal("stale rollback target was accepted")
	}
	if preview, err := ops.PreviewSwitch(ctx, 23, 2, true, &stale); preview != nil || err == nil {
		t.Fatal("stale rollback revision was accepted even with the current target")
	}
	current := int64(2)
	if preview, err := ops.PreviewSwitch(ctx, 23, 1, true, &current); preview != nil || err == nil {
		t.Fatal("wrong rollback target was accepted with the current revision")
	}
}

func TestStorageOperationsRejectsExpiredPreview(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	repo := repository.NewStorageConfigRepository(db)
	if err := repo.SetDefault(ctx, 1); err != nil {
		t.Fatal(err)
	}
	target := model.StorageConfig{ID: 2, Name: "expired-target", Provider: "local", Builtin: true}
	if err := repo.Create(ctx, &target); err != nil {
		t.Fatal(err)
	}
	ops := service.NewStorageConfigService(repo, nil, nil, nil, config.Storage{Local: config.LocalStorage{Dir: t.TempDir()}})
	preview := previewOperationsSwitch(t, ops, 17, target.ID, false)
	if err := db.Model(&model.StorageSwitch{}).Where("token = ?", preview.Token).Update("expires_at", time.Now().Add(-time.Minute)).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := ops.ConfirmSwitch(ctx, 17, preview.Token); err == nil {
		t.Fatal("expired switch preview was accepted")
	}
	if row, err := repo.GetDefault(ctx); err != nil || row.ID != 1 {
		t.Fatalf("original default changed: %+v, %v", row, err)
	}
}

func TestStorageOperationsLocksLocationAndRetiredReferences(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	repo := repository.NewStorageConfigRepository(db)
	repo.EnableQuotaReferences()
	row := model.StorageConfig{ID: 2, Name: "standby", Provider: "s3", Bucket: "before"}
	if err := repo.Create(ctx, &row); err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.User{}).Where("id = ?", 17).Update("avatar_storage_id", row.ID).Error; err != nil {
		t.Fatal(err)
	}
	if err := repo.Update(ctx, row.ID, row.Version, map[string]any{"bucket": "after"}); !errors.Is(err, repository.ErrInUse) {
		t.Fatalf("location edit with an avatar dependency: %v", err)
	}
	if err := db.Model(&model.User{}).Where("id = ?", 17).Update("avatar_storage_id", 0).Error; err != nil {
		t.Fatal(err)
	}
	if err := repo.RetireStorage(ctx, 17, row.ID, row.Version, "recovery-test"); err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.User{}).Where("id = ?", 17).Update("avatar_storage_id", row.ID).Error; err == nil {
		t.Fatal("new avatar referenced the retired bucket")
	}
	task := model.GenerationTask{ID: 111, UserID: 17, Kind: model.KindImage, Status: "queued", OutputStorageID: row.ID,
		InputJSON: []byte(`{}`), ConfigSnapshot: []byte(`{}`)}
	if err := db.Create(&task).Error; err == nil {
		t.Fatal("new generation referenced the retired bucket")
	}
}

func TestStorageOperationsRejectsStaleWriteAdmission(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	storageRepo := repository.NewStorageConfigRepository(db)
	target := model.StorageConfig{ID: 2, Name: "new-location", Provider: "s3", PathPrefix: "before"}
	if err := storageRepo.Create(ctx, &target); err != nil {
		t.Fatal(err)
	}
	if err := storageRepo.Update(ctx, target.ID, target.Version, map[string]any{"path_prefix": "after"}); err != nil {
		t.Fatal(err)
	}
	quota := repository.NewStorageQuotaRepository(db, true)
	intents := repository.NewQuotaUploadIntentRepository(db, quota)
	intent := &model.AssetUploadIntent{UserID: 17, StorageID: target.ID, ExpectedStorageVersion: target.Version,
		StorageKey: "stale-upload", DeclaredSize: 10, ExpiresAt: time.Now().Add(time.Hour)}
	if err := intents.Create(ctx, intent); !errors.Is(err, repository.ErrRevisionConflict) {
		t.Fatalf("stale direct upload version accepted: %v", err)
	}
	asset := &model.Asset{UserID: 17, StorageID: target.ID, ExpectedStorageVersion: target.Version, StorageKey: "stale-write", ByteSize: 10}
	if err := quota.BeginWrite(ctx, asset); !errors.Is(err, repository.ErrRevisionConflict) {
		t.Fatalf("stale asset write version accepted: %v", err)
	}
	deps, err := storageRepo.StorageDependencies(ctx, target.ID)
	if err != nil || deps.Total() != 0 {
		t.Fatalf("failed admissions left dependencies: %+v, %v", deps, err)
	}
}

func TestStorageOperationsRotatesCredentialsAcrossInstances(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	repo := repository.NewStorageConfigRepository(db)
	encryptionKey := "temporary test encryption key"
	secretsA := service.NewAIConfigService(repository.NewAIConfigRepository(db), nil, nil, encryptionKey)
	secretsB := service.NewAIConfigService(repository.NewAIConfigRepository(db), nil, nil, encryptionKey)
	row := model.StorageConfig{ID: 2, Name: "remote", Provider: "s3", Bucket: "test-bucket", Endpoint: "localhost:9000", Region: "us-east-1", AccessKeyID: "old-access"}
	if err := repo.Create(ctx, &row); err != nil {
		t.Fatal(err)
	}
	name := model.StorageSecretName(row.ID)
	if err := secretsA.SetSecret(ctx, name, "old-secret", 17); err != nil {
		t.Fatal(err)
	}
	if _, err := secretsB.Get(ctx, name); err != nil {
		t.Fatal(err)
	}
	opsA := service.NewStorageConfigService(repo, secretsA, nil, successfulOperationsProbe{}, config.Storage{})
	_, _, storesB := newOperationsInstance(db, secretsB)
	if _, err := storesB.Get(ctx, row.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := opsA.ReplaceSecret(ctx, 17, row.ID, "new-access", "new-secret"); err != nil {
		t.Fatal(err)
	}
	updated, err := storesB.Get(ctx, row.ID)
	if err != nil {
		t.Fatal(err)
	}
	if updated.Spec.AccessKey != "new-access" || updated.Spec.SecretKey != "new-secret" || updated.Version != row.Version+1 {
		t.Fatal("instance B did not resolve the new credential pair")
	}
	if err := db.Exec("ALTER TABLE ai_secrets ADD CONSTRAINT test_reject_rotation CHECK (updated_by <> 23)").Error; err != nil {
		t.Fatal(err)
	}
	if _, err := opsA.ReplaceSecret(ctx, 23, row.ID, "next-access", "next-secret"); err == nil {
		t.Fatal("rotation succeeded despite credential write failure")
	}
	current, err := storesB.Get(ctx, row.ID)
	if err != nil || current != updated {
		t.Fatal("failed rotation changed the live credentials or configuration version")
	}
}

type successfulOperationsProbe struct{}

func (successfulOperationsProbe) Probe(context.Context, storage.Spec) (storage.ProbeResult, error) {
	return storage.ProbeResult{OK: true}, nil
}

func TestStorageOperationsReportsGrowthAndSeparateHealth(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	repo := repository.NewStorageConfigRepository(db)
	ops := service.NewStorageConfigService(repo, nil, nil, nil, config.Storage{})
	if err := repo.SetDefault(ctx, 1); err != nil {
		t.Fatal(err)
	}
	asset := model.Asset{UserID: 17, StorageID: 1, StorageKey: "test/sample.png", Kind: "image", ByteSize: 110, Source: "upload"}
	if err := db.Create(&asset).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`INSERT INTO storage_usage_samples (storage_id, sample_day, bytes, sampled_at)
		VALUES (1, (clock_timestamp() AT TIME ZONE 'UTC')::date - 7, 25, clock_timestamp() - interval '7 days')`).Error; err != nil {
		t.Fatal(err)
	}
	if err := ops.SetBucketAlerts(ctx, model.StorageAlertSetting{StorageID: 1, CapacityBytes: 100, GrowthBytes: 80}); err != nil {
		t.Fatal(err)
	}
	if err := repo.SaveStorageHealth(ctx, &model.StorageHealthCheck{StorageID: 1, Version: 1,
		CheckedAt: time.Now().Add(-25 * time.Hour), Result: []byte(`{"ok":true}`)}); err != nil {
		t.Fatal(err)
	}
	overview, err := ops.StorageOverview(ctx)
	if err != nil || len(overview.Buckets) != 1 {
		t.Fatalf("overview: %+v, %v", overview, err)
	}
	bucket := overview.Buckets[0]
	if bucket.Purpose != "default" || bucket.Health != "stale" || bucket.Usage.UsedBytes != 110 || bucket.NetGrowth == nil || *bucket.NetGrowth != 85 {
		t.Fatalf("incorrect usage or health: %+v", bucket)
	}
	if labels := strings.Join(bucket.Alerts, ","); labels != "capacity,growth,stale" {
		t.Fatalf("incorrect alerts: %s", labels)
	}
}

type operationTestStores struct {
	stores  map[uint64]*storage.LocalStorage
	current uint64
}

func (r operationTestStores) Default(ctx context.Context) (*storage.Handle, error) {
	return r.Get(ctx, r.current)
}

func (r operationTestStores) Get(_ context.Context, id uint64) (*storage.Handle, error) {
	store := r.stores[id]
	if store == nil {
		return nil, storage.ErrStorageNotFound
	}
	return &storage.Handle{ID: id, Storage: store, Provider: storage.ProviderLocal}, nil
}
