package repository_test

import (
	"bytes"
	"context"
	"errors"
	"io"
	"mime/multipart"
	"net/http"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"

	"video-canvas/internal/config"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/repository"
	"video-canvas/internal/service"
	"video-canvas/internal/storage"
)

func TestStorageQuotaS3StagingAndReplay(t *testing.T) {
	endpoint := os.Getenv("TEST_STORAGE_S3_ENDPOINT")
	if endpoint == "" {
		t.Skip("未设置 TEST_STORAGE_S3_ENDPOINT，跳过隔离 S3 暂存集成测试")
	}
	db := storageQuotaDB(t)
	ctx := context.Background()
	store := quotaS3Store(t, endpoint)
	quota := repository.NewStorageQuotaRepository(db, true)
	intents := repository.NewQuotaUploadIntentRepository(db, quota)
	assets := service.NewAssetService(repository.NewAssetRepository(db), store, config.Storage{})
	assets.SetUploadIntents(intents)
	payload := []byte("review upload\n")
	view, err := assets.CreateUploadIntent(ctx, 17, service.UploadIntentInput{FileName: "test.txt", Size: int64(len(payload)), MimeType: "text/plain"})
	if err != nil || view.Mode != "direct" || view.Method != "post" {
		t.Fatalf("expected a multipart upload: %+v, %v", view, err)
	}
	intent, err := intents.GetByID(ctx, 17, view.IntentID)
	if err != nil || intent.StagingKey == "" || view.Fields["key"] != intent.StagingKey {
		t.Fatalf("upload must target staging: %+v, %v", intent, err)
	}
	postQuotaS3Upload(t, view, payload)
	first, err := assets.CompleteUpload(ctx, 17, view.IntentID)
	if err != nil {
		t.Fatal(err)
	}
	postQuotaS3Upload(t, view, bytes.Repeat([]byte("x"), len(payload)))
	replay, err := assets.CompleteUpload(ctx, 17, view.IntentID)
	if err != nil || replay.ID != first.ID {
		t.Fatalf("complete replay did not reuse the asset: %+v, %v", replay, err)
	}
	if usage, err := quota.Snapshot(ctx, 17); err != nil || usage.UsedBytes != int64(len(payload)) || usage.ReservedBytes != 0 {
		t.Fatalf("unexpected ledger after replay: %+v, %v", usage, err)
	}
	if err := db.Exec("UPDATE asset_upload_intents SET expires_at = now() - interval '2 hours' WHERE id = ?", view.IntentID).Error; err != nil {
		t.Fatal(err)
	}
	if count, err := assets.CleanupUploads(ctx, 10); err != nil || count != 1 {
		t.Fatalf("cleanup staged upload: %d, %v", count, err)
	}
	if _, err := store.Stat(ctx, intent.StagingKey); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("staging object should be gone: %v", err)
	}
	body, err := store.Open(ctx, intent.StorageKey)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = body.Close() })
	if got, err := io.ReadAll(body); err != nil || !bytes.Equal(got, payload) {
		t.Fatalf("signed upload changed the registered object: %q, %v", got, err)
	}
}

func TestStorageQuotaS3ProxyReusesIntentReservation(t *testing.T) {
	endpoint := os.Getenv("TEST_STORAGE_S3_ENDPOINT")
	if endpoint == "" {
		t.Skip("未设置 TEST_STORAGE_S3_ENDPOINT")
	}
	db := storageQuotaDB(t)
	ctx := t.Context()
	store := quotaS3Store(t, endpoint)
	quota := repository.NewStorageQuotaRepository(db, true)
	assets := service.NewAssetService(repository.NewAssetRepository(db), store, config.Storage{})
	assets.SetUploadIntents(repository.NewQuotaUploadIntentRepository(db, quota))
	payload := []byte("exact limit\n")
	size := int64(len(payload))
	if err := db.Exec("UPDATE storage_quota_policies SET default_bytes = ?", size).Error; err != nil {
		t.Fatal(err)
	}
	_, rejected := assets.CreateUploadIntent(ctx, 17, service.UploadIntentInput{FileName: "test.txt", Size: size + 1, MimeType: "text/plain"})
	var quotaError *errcode.Error
	if !errors.As(rejected, &quotaError) || quotaError.Code != errcode.ErrStorageQuotaExceeded.Code {
		t.Fatalf("expected quota refusal, got %v", rejected)
	}
	details, ok := quotaError.Data.(map[string]string)
	if !ok || details["required_bytes"] != "13" || details["available_bytes"] != "12" {
		t.Fatalf("expected exact required and available bytes, got %+v", quotaError.Data)
	}
	view, err := assets.CreateUploadIntent(ctx, 17, service.UploadIntentInput{FileName: "test.txt", Size: size, MimeType: "text/plain"})
	if err != nil || !view.ProxySupported {
		t.Fatalf("staged fallback not offered: %+v, %v", view, err)
	}
	if _, err := assets.ProxyUploadIntent(ctx, 23, view.IntentID, bytes.NewReader(payload)); !errors.Is(err, errcode.ErrUploadIntentNotFound) {
		t.Fatalf("foreign intent accessible: %v", err)
	}
	first, err := assets.ProxyUploadIntent(ctx, 17, view.IntentID, bytes.NewReader(payload))
	if err != nil || first.ByteSize != size {
		t.Fatalf("fallback could not settle the existing reservation: %+v, %v", first, err)
	}
	replay, err := assets.CompleteUpload(ctx, 17, view.IntentID)
	if err != nil || replay.ID != first.ID {
		t.Fatalf("fallback and completion diverged: %+v, %v", replay, err)
	}
	if snapshot, err := quota.Snapshot(ctx, 17); err != nil || snapshot.UsedBytes != size || snapshot.ReservedBytes != 0 {
		t.Fatalf("unexpected fallback accounting: %+v, %v", snapshot, err)
	}
}

type quotaS3Registry struct{ *storage.S3Storage }

func (r quotaS3Registry) Default(context.Context) (*storage.Handle, error) {
	return &storage.Handle{ID: 1, Storage: r.S3Storage, DirectUpload: true}, nil
}

func (r quotaS3Registry) Get(ctx context.Context, id uint64) (*storage.Handle, error) {
	if id != 1 {
		return nil, storage.ErrStorageNotFound
	}
	return r.Default(ctx)
}

func TestStorageQuotaS3CompletionUsesOriginalBucketAfterDefaultChange(t *testing.T) {
	endpoint := os.Getenv("TEST_STORAGE_S3_ENDPOINT")
	if endpoint == "" {
		t.Skip("未设置 TEST_STORAGE_S3_ENDPOINT")
	}
	db := storageQuotaDB(t)
	ctx := t.Context()
	store := quotaS3Store(t, endpoint)
	local, err := storage.NewLocal(config.LocalStorage{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.StorageConfig{ID: 2, Name: "new-default", Provider: "local"}).Error; err != nil {
		t.Fatal(err)
	}
	configurations := repository.NewStorageConfigRepository(db)
	configurations.EnableQuotaReferences()
	stores := &quotaSwitchableRegistry{quotaS3Registry: store, next: &storage.Handle{ID: 2, Storage: local}}
	quota := repository.NewStorageQuotaRepository(db, true)
	intents := repository.NewQuotaUploadIntentRepository(db, quota)
	assetRepo := repository.NewAssetRepository(db)
	assets := service.NewAssetService(assetRepo, stores, config.Storage{})
	assets.SetUploadIntents(intents)
	payload := []byte("in-flight across default change\n")
	view, err := assets.CreateUploadIntent(ctx, 17, service.UploadIntentInput{FileName: "test.txt", Size: int64(len(payload)), MimeType: "text/plain"})
	if err != nil || view.Mode != "direct" {
		t.Fatalf("create direct upload: %+v, %v", view, err)
	}
	if err := configurations.SetDefault(ctx, 2); err != nil {
		t.Fatal(err)
	}
	stores.switched = true
	if _, pending, err := configurations.CountRefs(ctx, 1, time.Now()); err != nil || pending != 1 {
		t.Fatalf("the original bucket must retain its in-flight dependency: %d, %v", pending, err)
	}
	postQuotaS3Upload(t, view, payload)
	intent, err := intents.GetByID(ctx, 17, view.IntentID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := assets.CompleteUpload(ctx, 17, view.IntentID); err != nil {
		t.Fatal(err)
	}
	registered, err := assetRepo.GetByStorageKey(ctx, intent.StorageKey)
	if err != nil || registered.StorageID != 1 {
		t.Fatalf("upload completed into the wrong storage: %+v, %v", registered, err)
	}
	if _, err := store.Stat(ctx, intent.StorageKey); err != nil {
		t.Fatalf("the original bucket did not receive the registered object: %v", err)
	}
	if _, err := local.Stat(ctx, intent.StorageKey); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("the in-flight upload wrote into the new default bucket: %v", err)
	}
}

type quotaSwitchableRegistry struct {
	quotaS3Registry
	next     *storage.Handle
	switched bool
}

func (r *quotaSwitchableRegistry) Default(ctx context.Context) (*storage.Handle, error) {
	if r.switched {
		return r.next, nil
	}
	return r.quotaS3Registry.Default(ctx)
}

func quotaS3Store(t *testing.T, endpoint string) quotaS3Registry {
	t.Helper()
	store, err := storage.NewFromSpec(newTestS3Bucket(t, endpoint))
	if err != nil {
		t.Fatal(err)
	}
	return quotaS3Registry{store}
}

func newTestS3Bucket(t *testing.T, endpoint string) storage.Spec {
	t.Helper()
	access, secret := os.Getenv("TEST_STORAGE_S3_ACCESS_KEY"), os.Getenv("TEST_STORAGE_S3_SECRET_KEY")
	ctx := context.Background()
	client, err := minio.New(endpoint, &minio.Options{Creds: credentials.NewStaticV4(access, secret, ""), Region: "us-east-1"})
	if err != nil {
		t.Fatal(err)
	}
	bucket := "quota-test-" + uuid.NewString()
	if err := client.MakeBucket(ctx, bucket, minio.MakeBucketOptions{Region: "us-east-1"}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		for obj := range client.ListObjects(cleanup, bucket, minio.ListObjectsOptions{Recursive: true}) {
			if obj.Err == nil {
				_ = client.RemoveObject(cleanup, bucket, obj.Key, minio.RemoveObjectOptions{})
			}
		}
		if err := client.RemoveBucket(cleanup, bucket); err != nil {
			t.Error(err)
		}
	})
	return storage.Spec{Provider: storage.ProviderS3, Endpoint: endpoint, Bucket: bucket,
		Region: "us-east-1", Addressing: storage.AddressingPath, AccessKey: access, SecretKey: secret}
}

func postQuotaS3Upload(t *testing.T, view *service.UploadIntentView, payload []byte) {
	t.Helper()
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	for key, value := range view.Fields {
		if err := form.WriteField(key, value); err != nil {
			t.Fatal(err)
		}
	}
	file, err := form.CreateFormFile("file", "test.txt")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := file.Write(payload); err != nil {
		t.Fatal(err)
	}
	if err := form.Close(); err != nil {
		t.Fatal(err)
	}
	client := &http.Client{Timeout: 5 * time.Second}
	response, err := client.Post(view.URL, form.FormDataContentType(), &body)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode >= 300 {
		detail, _ := io.ReadAll(response.Body)
		t.Fatalf("upload failed: %d %s", response.StatusCode, detail)
	}
}
