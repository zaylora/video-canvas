package repository_test

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"gorm.io/datatypes"

	"video-canvas/internal/config"
	"video-canvas/internal/model"
	"video-canvas/internal/repository"
	"video-canvas/internal/storage"
)

func TestStorageCleanupCloudReconciliation(t *testing.T) {
	endpoint := os.Getenv("TEST_STORAGE_S3_ENDPOINT")
	if endpoint == "" {
		t.Skip("未设置 TEST_STORAGE_S3_ENDPOINT")
	}
	db := storageQuotaDB(t)
	if err := db.Model(&model.User{}).Where("id = 23").Update("role", model.RoleSuperAdmin).Error; err != nil {
		t.Fatal(err)
	}
	cloud := quotaS3Store(t, endpoint)
	const orphan = "u17/202612/orphan.png"
	const inflight = "u17/202612/uploading.png"
	const draftKey = "u17/202612/draft.png"
	const missing = "u17/202612/missing.png"
	for _, key := range []string{orphan, inflight, draftKey, "other/unmanaged.png"} {
		if err := cloud.Put(t.Context(), key, strings.NewReader("abc"), 3, "image/png"); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Create(&model.AssetUploadIntent{StorageID: 1, UserID: 17, StorageKey: inflight, ExpiresAt: time.Now().Add(time.Hour)}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.CanvasMediaDraft{CanvasID: 1, ActorID: 17, DraftID: "draft", State: "ready",
		StorageID: 1, StorageKey: draftKey, Metadata: datatypes.JSON(`{}`), ExpiresAt: time.Now().Add(time.Hour)}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.Asset{UserID: 17, StorageID: 1, StorageKey: missing, ByteSize: 3, Kind: "image", Source: "upload"}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.StorageConfig{ID: 2, Name: "other-test", Provider: "local"}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.Asset{UserID: 23, StorageID: 2, StorageKey: orphan, ByteSize: 3, Kind: "image", Source: "upload"}).Error; err != nil {
		t.Fatal(err)
	}
	call := storageHTTP(t, db, repository.NewStorageQuotaRepository(db, false), cloud)
	const url = "/admin/storage-lifecycle/reconciliation"
	for _, direction := range []string{"remote", "registered"} {
		result := call(http.MethodPost, url+"/scan", 23, `{"storage_id":1,"direction":"`+direction+`"}`)
		if result.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", direction, result.Code, result.Body)
		}
	}
	result := call(http.MethodGet, url+"?storage_id=1", 23, "")
	body := result.Body.String()
	if result.Code != http.StatusOK || !strings.Contains(body, orphan) || !strings.Contains(body, missing) ||
		strings.Contains(body, inflight) || strings.Contains(body, draftKey) || strings.Contains(body, "unmanaged.png") {
		t.Fatalf("findings: %d %s", result.Code, body)
	}
	assertLifecycleUsage(t, db, 3)
}

func TestStorageReconciliationReviewBelongsToCurrentScan(t *testing.T) {
	db := storageQuotaDB(t)
	repo := repository.NewStorageLifecycleRepository(db)
	request := model.StorageReconciliationScan{StorageID: 1, Direction: "remote"}
	observation := model.StorageReconciliationFinding{ObjectKey: "u17/202612/orphan.png", Kind: "orphan", ByteSize: 3}
	save := func() uint64 {
		t.Helper()
		result, err := repo.SaveReconciliation(t.Context(), 23, request, 1, model.StorageReconciliationResult{}, []model.StorageReconciliationFinding{observation}, nil)
		if err != nil {
			t.Fatal(err)
		}
		return result.ScanID
	}
	read := func() model.StorageReconciliationFinding {
		t.Helper()
		rows, err := repo.ReconciliationFindings(t.Context(), model.StorageReconciliationFilter{StorageID: 1})
		if err != nil || len(rows) != 1 {
			t.Fatalf("findings: %+v, %v", rows, err)
		}
		return rows[0]
	}
	previousScan := save()
	first := read()
	if err := repo.ReviewReconciliation(t.Context(), 23, first.ID, previousScan, "first scan reviewed"); err != nil {
		t.Fatal(err)
	}
	if reviewed := read(); reviewed.ReviewedAt == nil || reviewed.ReviewNote != "first scan reviewed" {
		t.Fatalf("current review missing: %+v", reviewed)
	}
	observation.ByteSize = 6
	currentScan := save()
	if row := read(); row.ID != first.ID || row.ScanID != currentScan || row.ByteSize != 6 || row.ReviewedAt != nil || row.ReviewNote != "" || row.Sightings != 2 {
		t.Fatalf("new evidence should require review: %+v", row)
	}
	if err := repo.ReviewReconciliation(t.Context(), 23, first.ID, previousScan, "stale"); !errors.Is(err, repository.ErrStorageLifecycleConflict) {
		t.Fatalf("stale review: %v", err)
	}
	var savedReviews int64
	if err := db.Table("storage_reconciliation_reviews").Where("finding_id = ? AND scan_id = ?", first.ID, previousScan).Count(&savedReviews).Error; err != nil || savedReviews != 1 {
		t.Fatalf("previous review history: %d, %v", savedReviews, err)
	}
}

func TestStorageReconciliationUpdatesEvidenceAfterVisibilityRecovers(t *testing.T) {
	repo := repository.NewStorageLifecycleRepository(storageQuotaDB(t))
	request := model.StorageReconciliationScan{StorageID: 1, Direction: "registered"}
	observation := model.StorageReconciliationFinding{ObjectKey: "u17/202612/existing.png", AssetID: 1, UserID: 17, ByteSize: 3}
	steps := []struct {
		kind string
		open []string
	}{
		{kind: "missing", open: []string{"missing"}},
		{kind: "visibility_unknown", open: []string{"missing", "visibility_unknown"}},
		{kind: "size_mismatch", open: []string{"size_mismatch"}},
		{kind: "visibility_unknown", open: []string{"size_mismatch", "visibility_unknown"}},
		{kind: "", open: nil},
	}
	for _, step := range steps {
		observation.Kind = step.kind
		var findings []model.StorageReconciliationFinding
		var healthy []string
		if step.kind == "" {
			healthy = []string{observation.ObjectKey}
		} else {
			findings = []model.StorageReconciliationFinding{observation}
		}
		if _, err := repo.SaveReconciliation(t.Context(), 23, request, 1, model.StorageReconciliationResult{}, findings, healthy); err != nil {
			t.Fatal(err)
		}
		rows, err := repo.ReconciliationFindings(t.Context(), model.StorageReconciliationFilter{StorageID: 1})
		if err != nil {
			t.Fatal(err)
		}
		assertOpenReconciliationFindings(t, step.kind, rows, step.open)
	}
}

func assertOpenReconciliationFindings(t *testing.T, observation string, rows []model.StorageReconciliationFinding, want []string) {
	t.Helper()
	open := make(map[string]bool)
	for _, row := range rows {
		if row.ResolvedAt == nil {
			open[row.Kind] = true
		}
	}
	if len(open) != len(want) {
		t.Fatalf("observation %q: open %v, want %v", observation, open, want)
	}
	for _, kind := range want {
		if !open[kind] {
			t.Fatalf("observation %q: missing open finding %s", observation, kind)
		}
	}
}

func TestStorageReconciliationConcurrentObservationsKeepOneDefiniteStatus(t *testing.T) {
	repo := repository.NewStorageLifecycleRepository(storageQuotaDB(t))
	request := model.StorageReconciliationScan{StorageID: 1, Direction: "registered"}
	for attempt := range 12 {
		key := fmt.Sprintf("u17/202612/concurrent-%d.png", attempt)
		start := make(chan struct{})
		failures := make(chan error, 2)
		var workers sync.WaitGroup
		for _, kind := range []string{"missing", "size_mismatch"} {
			workers.Go(func() {
				<-start
				finding := model.StorageReconciliationFinding{ObjectKey: key, Kind: kind, AssetID: 1, UserID: 17, ByteSize: 3}
				_, err := repo.SaveReconciliation(t.Context(), 23, request, 1, model.StorageReconciliationResult{}, []model.StorageReconciliationFinding{finding}, nil)
				failures <- err
			})
		}
		close(start)
		workers.Wait()
		close(failures)
		for err := range failures {
			if err != nil {
				t.Fatal(err)
			}
		}
		rows, err := repo.ReconciliationFindings(t.Context(), model.StorageReconciliationFilter{StorageID: 1})
		if err != nil {
			t.Fatal(err)
		}
		var active int
		for _, row := range rows {
			if row.ObjectKey == key && row.ResolvedAt == nil {
				active++
			}
		}
		if active != 1 {
			t.Fatalf("%s: conflicting evidence left %d open statuses", key, active)
		}
	}
}

type cleanupHTTP func(string, string, uint64, string) *httptest.ResponseRecorder

func checkCleanupMedia(t *testing.T, call cleanupHTTP, asset model.Asset, content string) {
	t.Helper()
	path := fmt.Sprintf("/me/storage-cleanup/media/%d", asset.ID)
	if denied := call(http.MethodGet, path, 23, ""); denied.Code != http.StatusNotFound {
		t.Fatalf("preview exposed to another user: %d", denied.Code)
	}
	response := call(http.MethodGet, path, 17, "")
	if response.Code != http.StatusOK || response.Body.String() != content || response.Header().Get("Content-Type") != "text/plain; charset=utf-8" ||
		response.Header().Get("Cache-Control") != "private, no-store" || response.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("incorrect preview: %d %v %q", response.Code, response.Header(), response.Body)
	}
}

func TestStorageCleanupTrashPreview(t *testing.T) {
	db := storageQuotaDB(t)
	local, err := storage.NewLocal(config.LocalStorage{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	const content = "<script>plain text</script>"
	asset := model.Asset{UserID: 17, StorageID: 1, StorageKey: "u17/202612/preview.txt", ByteSize: int64(len(content)),
		Kind: "text", Source: "upload", MimeType: "text/plain"}
	if err := db.Create(&asset).Error; err != nil {
		t.Fatal(err)
	}
	if err := local.Put(t.Context(), asset.StorageKey, strings.NewReader(content), asset.ByteSize, asset.MimeType); err != nil {
		t.Fatal(err)
	}
	repo := repository.NewStorageLifecycleRepository(db)
	preview, err := repo.PrepareCleanup(t.Context(), asset.UserID, "trash", []uint64{asset.ID})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := repo.ConfirmCleanup(t.Context(), asset.UserID, preview.ID); err != nil {
		t.Fatal(err)
	}
	handle := &storage.Handle{ID: 1, Storage: local, Provider: storage.ProviderLocal}
	call := storageHTTP(t, db, repository.NewStorageQuotaRepository(db, false), cleanupPreviewRegistry{handle})
	checkCleanupMedia(t, call, asset, content)
}

type cleanupPreviewRegistry struct{ handle *storage.Handle }

func (s cleanupPreviewRegistry) Default(context.Context) (*storage.Handle, error) {
	return s.handle, nil
}
func (s cleanupPreviewRegistry) Get(context.Context, uint64) (*storage.Handle, error) {
	return s.handle, nil
}
