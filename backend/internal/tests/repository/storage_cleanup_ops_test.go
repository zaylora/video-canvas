package repository_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"

	"video-canvas/internal/model"
	"video-canvas/internal/repository"
	"video-canvas/internal/service"
	"video-canvas/internal/storage"
)

func TestStorageCleanupAdminRetryOriginalTask(t *testing.T) {
	endpoint := os.Getenv("TEST_STORAGE_S3_ENDPOINT")
	if endpoint == "" {
		t.Skip("未设置 TEST_STORAGE_S3_ENDPOINT")
	}
	ctx := t.Context()
	db := storageQuotaDB(t)
	if err := db.Model(&model.User{}).Where("id = 23").Update("role", model.RoleSuperAdmin).Error; err != nil {
		t.Fatal(err)
	}
	cloud := quotaS3Store(t, endpoint)
	asset := model.Asset{UserID: 17, StorageID: 1, StorageKey: "u17/202612/retry.png", Kind: "image", Source: "upload", ByteSize: 3, FileName: "retry.png"}
	if err := db.Create(&asset).Error; err != nil {
		t.Fatal(err)
	}
	if err := cloud.Put(ctx, asset.StorageKey, strings.NewReader("123"), 3, "image/png"); err != nil {
		t.Fatal(err)
	}
	repo := repository.NewStorageLifecycleRepository(db)
	preview, err := repo.PrepareCleanup(ctx, 17, "purge", []uint64{asset.ID})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := repo.ConfirmCleanup(ctx, 17, preview.ID); err != nil {
		t.Fatal(err)
	}
	rejected := &storage.Handle{ID: 1, Storage: cleanupRejectDelete(cloud)}
	if err := service.NewStorageLifecycleService(repo, cleanupPreviewRegistry{rejected}).Process(ctx); err != nil {
		t.Fatal(err)
	}
	assertLifecycleState(t, repo, asset.ID, "deleting")
	assertLifecycleUsage(t, db, asset.ByteSize)
	if _, err := cloud.Stat(ctx, asset.StorageKey); err != nil {
		t.Fatalf("object did not survive the failed attempt: %v", err)
	}
	checkAdminRetry(t, storageHTTP(t, db, repository.NewStorageQuotaRepository(db, false), cloud), asset.ID)
	if err := service.NewStorageLifecycleService(repo, cloud).Process(ctx); err != nil {
		t.Fatal(err)
	}
	assertLifecycleState(t, repo, asset.ID, "deleted")
	assertLifecycleUsage(t, db, 0)
	if _, err := cloud.Stat(ctx, asset.StorageKey); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("object survived retry: %v", err)
	}
}

type cleanupRejectDelete struct{ *storage.S3Storage }

func (cleanupRejectDelete) Delete(context.Context, string) error {
	return errors.New("测试注入远端删除失败")
}

func TestStorageCleanupVersionEvidence(t *testing.T) {
	endpoint := os.Getenv("TEST_STORAGE_S3_ENDPOINT")
	if endpoint == "" {
		t.Skip("未设置 TEST_STORAGE_S3_ENDPOINT")
	}
	ctx := t.Context()
	spec := newTestS3Bucket(t, endpoint)
	spec.PathPrefix = "tenant"
	client, err := minio.New(endpoint, &minio.Options{Creds: credentials.NewStaticV4(spec.AccessKey, spec.SecretKey, ""), Region: spec.Region})
	if err != nil {
		t.Fatal(err)
	}
	if err := client.EnableVersioning(ctx, spec.Bucket); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { cleanCleanupFixtureVersions(t, client, spec.Bucket) })
	cloud, err := storage.NewFromSpec(spec)
	if err != nil {
		t.Fatal(err)
	}
	const key = "u17/202612/evidence.png"
	for _, name := range []string{key, key, key + "-neighbor"} {
		if err := cloud.Put(ctx, name, strings.NewReader("abc"), 3, "image/png"); err != nil {
			t.Fatal(err)
		}
	}
	if err := cloud.CheckPermanentDeletion(ctx); err == nil {
		t.Fatal("permanent deletion accepted for a versioned bucket")
	}
	if err := client.RemoveObject(ctx, spec.Bucket, "tenant/"+key, minio.RemoveObjectOptions{}); err != nil {
		t.Fatal(err)
	}
	versions, markers, err := cloud.ReconciliationObjectVersions(ctx, key)
	if err != nil || versions != 2 || markers != 1 {
		t.Fatalf("version evidence must count exact object only: %d versions, %d markers, %v", versions, markers, err)
	}
}

func cleanCleanupFixtureVersions(t *testing.T, client *minio.Client, bucket string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for item := range client.ListObjects(ctx, bucket, minio.ListObjectsOptions{WithVersions: true, Recursive: true}) {
		if item.Err != nil {
			t.Error(item.Err)
			return
		}
		if err := client.RemoveObject(ctx, bucket, item.Key, minio.RemoveObjectOptions{VersionID: item.VersionID}); err != nil {
			t.Error(err)
		}
	}
}

func checkAdminRetry(t *testing.T, call cleanupHTTP, id uint64) {
	t.Helper()
	const base = "/admin/storage-lifecycle"
	path := fmt.Sprintf("%s/reconciliation/deletion-tasks/%d", base, id)
	if result := call(http.MethodGet, path, 17, ""); result.Code != http.StatusForbidden {
		t.Fatalf("regular user can inspect admin deletion task: %d", result.Code)
	}
	response := call(http.MethodGet, path, 23, "")
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"version_status":"unversioned"`) ||
		!strings.Contains(response.Body.String(), `"versions":1`) || !strings.Contains(response.Body.String(), `"delete_failed"`) {
		t.Fatalf("missing deletion evidence: %d %s", response.Code, response.Body)
	}
	body := fmt.Sprintf(`{"kind":"retry","ids":["%d"]}`, id)
	response = call(http.MethodPost, base+"/batches", 23, body)
	var batch struct{ Data model.StorageLifecycleBatch }
	if err := json.Unmarshal(response.Body.Bytes(), &batch); response.Code != http.StatusOK || err != nil || len(batch.Data.Items) != 1 || batch.Data.Items[0].AssetID != id {
		t.Fatalf("wrong retry preview: %d %s", response.Code, response.Body)
	}
	confirm := base + "/batches/" + batch.Data.ID + "/confirm"
	for range 2 {
		if result := call(http.MethodPost, confirm, 23, ""); result.Code != http.StatusOK || !strings.Contains(result.Body.String(), `"applied":1`) {
			t.Fatalf("retry did not schedule original job: %d %s", result.Code, result.Body)
		}
	}
	if audit := call(http.MethodGet, path, 23, "").Body.String(); strings.Count(audit, `"retry_requested"`) != 1 {
		t.Fatalf("retry was not idempotent: %s", audit)
	}
}
