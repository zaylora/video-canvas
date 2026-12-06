package repository_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"gorm.io/datatypes"
	"gorm.io/gorm"

	"video-canvas/internal/config"
	"video-canvas/internal/handler"
	"video-canvas/internal/middleware"
	"video-canvas/internal/migration"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/utils"
	"video-canvas/internal/provider"
	. "video-canvas/internal/repository"
	"video-canvas/internal/router"
	"video-canvas/internal/service"
	"video-canvas/internal/storage"
)

func storageQuotaDB(t *testing.T) *gorm.DB {
	t.Helper()
	db := isolatedDB(t)
	if err := migration.Run(context.Background(), db, migration.Options{}); err != nil {
		t.Fatal(err)
	}
	if err := db.Create([]model.User{{BaseModel: model.BaseModel{ID: 17}, Username: "first"}, {BaseModel: model.BaseModel{ID: 23}, Username: "second"}}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.StorageConfig{ID: 1, Name: "local-test", Provider: "local"}).Error; err != nil {
		t.Fatal(err)
	}
	return db
}

func TestStorageQuotaPolicyHistoryPagesPastRecentWindow(t *testing.T) {
	db := storageQuotaDB(t)
	quota := NewStorageQuotaRepository(db, true)
	versions := make([]model.StorageQuotaPolicy, 105)
	for index := range versions {
		versions[index] = model.StorageQuotaPolicy{State: "published", Reason: "历史版本"}
	}
	if err := db.Create(&versions).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.StorageQuotaPolicy{State: "draft", Reason: "草稿"}).Error; err != nil {
		t.Fatal(err)
	}
	var cursor uint64
	for offset := 0; offset < 100; offset += 20 {
		rows, err := quota.PolicyHistory(context.Background(), cursor)
		if err != nil || len(rows) != 20 || rows[0].ID != versions[104-offset].ID || rows[19].ID != versions[85-offset].ID {
			t.Fatalf("offset %d: got %d rows, err %v", offset, len(rows), err)
		}
		cursor = rows[19].ID
	}
	rows, err := quota.PolicyHistory(context.Background(), cursor)
	if err != nil || len(rows) < 5 || rows[4].ID != versions[0].ID {
		t.Fatalf("older history: got %d rows, err %v", len(rows), err)
	}
}

func TestStorageQuotaSerializesReservations(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := context.Background()
	quota := NewStorageQuotaRepository(db, true)
	if err := db.Exec("UPDATE storage_quota_policies SET default_bytes = 100").Error; err != nil {
		t.Fatal(err)
	}
	results := make(chan error, 8)
	var workers sync.WaitGroup
	for index := range cap(results) {
		workers.Go(func() {
			results <- quota.Reserve(ctx, fmt.Sprintf("upload:%d", index), map[uint64]int64{17: 30})
		})
	}
	workers.Wait()
	close(results)
	accepted := 0
	for err := range results {
		if err == nil {
			accepted++
		} else if !errors.Is(err, ErrStorageQuotaExceeded) {
			t.Fatal(err)
		}
	}
	snapshot, err := quota.Snapshot(ctx, 17)
	if err != nil || accepted != 3 || snapshot.ReservedBytes != 90 || snapshot.AvailableBytes == nil || *snapshot.AvailableBytes != 10 {
		t.Fatalf("accepted %d, snapshot %+v, %v", accepted, snapshot, err)
	}
}

func TestStorageQuotaReservationReplayAndAtomicity(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := context.Background()
	quota := NewStorageQuotaRepository(db, true)
	if err := db.Exec("UPDATE storage_quota_policies SET default_bytes = 100").Error; err != nil {
		t.Fatal(err)
	}
	insertUsageAsset(t, db, model.Asset{UserID: 23, StorageID: 1, StorageKey: "existing", ByteSize: 80})
	if err := quota.Reserve(ctx, "copy:blocked", map[uint64]int64{17: 30, 23: 30}); !errors.Is(err, ErrStorageQuotaExceeded) {
		t.Fatalf("expected quota error, got %v", err)
	}
	first, err := quota.Snapshot(ctx, 17)
	if err != nil || first.ReservedBytes != 0 {
		t.Fatalf("partial reservation: %+v, %v", first, err)
	}
	for range 2 {
		if err := quota.Reserve(ctx, "copy:ok", map[uint64]int64{17: 30, 23: 20}); err != nil {
			t.Fatal(err)
		}
	}
	if err := quota.Reserve(ctx, "copy:ok", map[uint64]int64{17: 31, 23: 20}); !errors.Is(err, ErrRevisionConflict) {
		t.Fatalf("expected replay conflict, got %v", err)
	}
	for range 2 {
		if err := quota.Release(ctx, "copy:ok"); err != nil {
			t.Fatal(err)
		}
	}
	if err := quota.Reserve(ctx, "copy:ok", map[uint64]int64{17: 30, 23: 20}); !errors.Is(err, ErrRevisionConflict) {
		t.Fatalf("released operation must not reopen: %v", err)
	}
}

func TestStorageQuotaDirectSettlementSurvivesLowerLimit(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := context.Background()
	intents := NewQuotaUploadIntentRepository(db, NewStorageQuotaRepository(db, true))
	intent := &model.AssetUploadIntent{UserID: 17, StorageID: 1, StorageKey: "direct", DeclaredSize: 60, ExpiresAt: time.Now().Add(time.Hour)}
	if err := intents.Create(ctx, intent); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("UPDATE storage_quota_policies SET default_bytes = 10").Error; err != nil {
		t.Fatal(err)
	}
	for range 2 {
		asset := &model.Asset{UserID: 17, StorageID: 1, StorageKey: "direct", ByteSize: 60}
		if err := intents.CompleteAsset(ctx, intent.ID, time.Now(), asset); err != nil || asset.ID == 0 {
			t.Fatalf("settlement: asset %+v, %v", asset, err)
		}
	}
	snapshot, err := NewStorageQuotaRepository(db, true).Snapshot(ctx, 17)
	if err != nil || snapshot.UsedBytes != 60 || snapshot.ReservedBytes != 0 || snapshot.AvailableBytes == nil || *snapshot.AvailableBytes != 0 {
		t.Fatalf("settled snapshot %+v, %v", snapshot, err)
	}
}

func TestStorageQuotaPolicyPublicationAndUserOverride(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := context.Background()
	quota := NewStorageQuotaRepository(db, true)
	insertUsageAsset(t, db, model.Asset{UserID: 17, StorageID: 1, StorageKey: "existing", ByteSize: 80})
	limit := int64(60)
	draft, err := quota.SaveDraft(ctx, 17, 0, 1, &limit, map[string]model.StorageQuotaPlan{"team": {Name: "Team", Bytes: 100}}, "设置网站默认额度")
	if err != nil {
		t.Fatal(err)
	}
	future := time.Now().Add(time.Hour).UTC().Truncate(time.Second)
	preview, err := quota.Preview(ctx, 17, draft.ID, &future)
	if err != nil || preview.NewlyOverLimit != 1 || preview.Affected != 2 {
		t.Fatalf("preview %+v, %v", preview, err)
	}
	if _, err := quota.Publish(ctx, 23, draft.ID, preview.ID, "套用默认额度"); !errors.Is(err, ErrRevisionConflict) {
		t.Fatalf("another actor used preview: %v", err)
	}
	if _, err := quota.Publish(ctx, 17, draft.ID, preview.ID, "套用默认额度"); err != nil {
		t.Fatal(err)
	}
	before, err := quota.Snapshot(ctx, 17)
	if err != nil || before.LimitBytes != nil {
		t.Fatalf("future policy became active: %+v, %v", before, err)
	}
	if err := db.Exec("UPDATE storage_quota_policies SET effective_at = now() - interval '1 second' WHERE id = ?", draft.ID).Error; err != nil {
		t.Fatal(err)
	}
	override := int64(90)
	set := model.StorageQuotaEntitlement{UserID: 17, PlanKey: "team", OverrideBytes: &override, GrantBytes: 20, GrantExpiresAt: &future}
	if _, err := quota.SetEntitlement(ctx, 23, set, "临时扩容"); err != nil {
		t.Fatal(err)
	}
	if _, err := quota.SetEntitlement(ctx, 23, set, "过期版本"); !errors.Is(err, ErrRevisionConflict) {
		t.Fatalf("stale revision accepted: %v", err)
	}
	after, err := quota.Snapshot(ctx, 17)
	if err != nil || after.PolicyID != draft.ID || after.LimitBytes == nil || *after.LimitBytes != 110 || after.Source != "override" || after.GrantExpiresAt == nil {
		t.Fatalf("override snapshot: %+v, %v", after, err)
	}
	if err := db.Exec("UPDATE storage_quota_entitlements SET grant_expires_at = now() - interval '1 second'").Error; err != nil {
		t.Fatal(err)
	}
	if expired, err := quota.Snapshot(ctx, 17); err != nil || expired.LimitBytes == nil || *expired.LimitBytes != 90 || expired.GrantExpiresAt != nil {
		t.Fatalf("expired expansion should restore the override: %+v, %v", expired, err)
	}
	assertStoragePolicyRollback(t, quota, draft.ID)
}

func assertStoragePolicyRollback(t *testing.T, quota *StorageQuotaRepository, activeID uint64) {
	t.Helper()
	ctx := t.Context()
	rollback, err := quota.SaveDraft(ctx, 17, 0, activeID, nil, nil, "恢复初始默认额度")
	if err != nil {
		t.Fatal(err)
	}
	preview, err := quota.Preview(ctx, 17, rollback.ID, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := quota.Publish(ctx, 17, rollback.ID, preview.ID, "确认恢复"); err != nil {
		t.Fatal(err)
	}
	if restored, err := quota.Snapshot(ctx, 23); err != nil || restored.PolicyID != rollback.ID || restored.LimitBytes != nil {
		t.Fatalf("rollback should publish a new unlimited policy: %+v, %v", restored, err)
	}
}

func TestStorageQuotaPreviewUsesTheSameSaturatedLimitAsSnapshot(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	quota := NewStorageQuotaRepository(db, true)
	if err := db.Exec("UPDATE storage_quota_policies SET default_bytes = ?", int64(math.MaxInt64)).Error; err != nil {
		t.Fatal(err)
	}
	expiry := time.Now().Add(time.Hour)
	if _, err := quota.SetEntitlement(ctx, 17, model.StorageQuotaEntitlement{UserID: 17, GrantBytes: 2, GrantExpiresAt: &expiry}, "扩容"); err != nil {
		t.Fatal(err)
	}
	limit := int64(math.MaxInt64 - 1)
	draft, err := quota.SaveDraft(ctx, 17, 0, 1, &limit, nil, "修改默认额度")
	if err != nil {
		t.Fatal(err)
	}
	preview, err := quota.Preview(ctx, 17, draft.ID, nil)
	if err != nil || preview.Affected != 1 {
		t.Fatalf("the upper-bound expansion keeps one effective quota unchanged: %+v, %v", preview, err)
	}
}

func TestStorageQuotaAccountKeepsEntitlementAndUsageConsistent(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	quota := NewStorageQuotaRepository(db, true)
	if err := db.Model(&model.User{}).Where("id = ?", 17).Update("role", model.RoleSuperAdmin).Error; err != nil {
		t.Fatal(err)
	}
	override := int64(1)
	if _, err := quota.SetEntitlement(ctx, 17, model.StorageQuotaEntitlement{UserID: 23, OverrideBytes: &override}, "初始额度"); err != nil {
		t.Fatal(err)
	}
	reader := service.NewStorageQuotaService(quota)
	writeErr := make(chan error, 1)
	stop := make(chan struct{})
	go updateQuotaWhileReading(ctx, db, stop, writeErr)
	defer func() {
		close(stop)
		if err := <-writeErr; err != nil {
			t.Error(err)
		}
	}()
	for range 50 {
		view, err := reader.Account(ctx, 17, 23)
		if err != nil || view.Entitlement.OverrideBytes == nil || view.Quota.LimitBytes == nil ||
			*view.Entitlement.OverrideBytes != *view.Quota.LimitBytes {
			t.Fatalf("account mixed different policy snapshots: %+v, %v", view, err)
		}
	}
}

func updateQuotaWhileReading(ctx context.Context, db *gorm.DB, stop <-chan struct{}, result chan<- error) {
	for {
		select {
		case <-stop:
			result <- nil
			return
		default:
		}
		if err := db.WithContext(ctx).Exec("UPDATE storage_quota_entitlements SET override_bytes = 3 - override_bytes WHERE user_id = 23").Error; err != nil {
			result <- err
			return
		}
	}
}

func TestStorageQuotaAssetWriteRollsBackAndRemainsRecoverable(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := context.Background()
	quota := NewStorageQuotaRepository(db, true)
	asset := &model.Asset{UserID: 17, StorageID: 1, StorageKey: "server-write", ByteSize: 60}
	if err := quota.BeginWrite(ctx, asset); err != nil {
		t.Fatal(err)
	}
	registration := db.Begin()
	if err := registration.Create(asset).Error; err != nil {
		_ = registration.Rollback().Error
		t.Fatal(err)
	}
	if err := registration.Rollback().Error; err != nil {
		t.Fatal(err)
	}
	before, err := quota.Snapshot(ctx, 17)
	if err != nil || before.ReservedBytes != 60 || before.UsedBytes != 0 {
		t.Fatalf("after rollback: %+v, %v", before, err)
	}
	if err := db.Exec("UPDATE storage_quota_writes SET cleanup_after = now()").Error; err != nil {
		t.Fatal(err)
	}
	writes, err := quota.ClaimExpiredWrites(ctx, 10)
	if err != nil || len(writes) != 1 || writes[0].StorageID != 1 || writes[0].StorageKey != "server-write" {
		t.Fatalf("missing cleanup target: %+v, %v", writes, err)
	}
	if err := db.Create(asset).Error; err == nil {
		t.Fatal("cleanup and registration both succeeded")
	}
	if err := quota.FinishWriteCleanup(ctx, writes[0]); err != nil {
		t.Fatal(err)
	}
	after, err := quota.Snapshot(ctx, 17)
	if err != nil || after.ReservedBytes != 0 || after.UsedBytes != 0 {
		t.Fatalf("after verified cleanup: %+v, %v", after, err)
	}
}

func TestStorageQuotaAssetRegistrationSettlesAtomically(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := context.Background()
	quota := NewStorageQuotaRepository(db, true)
	asset := &model.Asset{UserID: 17, StorageID: 1, StorageKey: "generated", ByteSize: 60}
	if err := quota.BeginWrite(ctx, asset); err != nil {
		t.Fatal(err)
	}
	asset.ByteSize = 55
	if err := NewAssetRepository(db).Create(ctx, asset); err != nil {
		t.Fatal(err)
	}
	snapshot, err := quota.Snapshot(ctx, 17)
	if err != nil || snapshot.UsedBytes != 55 || snapshot.ReservedBytes != 0 {
		t.Fatalf("after settlement: %+v, %v", snapshot, err)
	}
}

func TestStorageQuotaGenerationReservationSurvivesDowngradeAndCancellation(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := context.Background()
	quota := NewStorageQuotaRepository(db, true)
	if err := db.Exec("UPDATE storage_quota_policies SET default_bytes = 100").Error; err != nil {
		t.Fatal(err)
	}
	gen := NewGenerationTaskRepository(db)
	gen.SetStorageQuota(quota, 80)
	task := &model.GenerationTask{UserID: 17, Status: model.TaskPending, Kind: model.KindVideo,
		InputJSON: datatypes.JSON(`{}`), ConfigSnapshot: datatypes.JSON(`{}`), DeadlineAt: time.Now().Add(time.Hour)}
	if err := gen.WithTx(ctx, func(tx GenerationTaskTx) error {
		if _, err := tx.InsertTask(ctx, task); err != nil {
			return err
		}
		return tx.EnqueueTask(ctx, task)
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("UPDATE storage_quota_policies SET default_bytes = 10").Error; err != nil {
		t.Fatal(err)
	}
	snapshot, err := quota.Snapshot(ctx, 17)
	if err != nil || snapshot.ReservedBytes != 80 {
		t.Fatalf("task submission: %+v, %v", snapshot, err)
	}
	asset := &model.Asset{UserID: 17, StorageID: 1, StorageKey: "task-attempt", ByteSize: 60, TaskID: &task.ID}
	if err := quota.BeginWrite(ctx, asset); err != nil {
		t.Fatal(err)
	}
	if err := db.Model(task).Update("status", model.TaskCanceled).Error; err != nil {
		t.Fatal(err)
	}
	snapshot, err = quota.Snapshot(ctx, 17)
	if err != nil || snapshot.ReservedBytes != 60 {
		t.Fatalf("in-flight object lost its reservation: %+v, %v", snapshot, err)
	}
	asset.StorageKey = "task-late-attempt"
	if err := quota.BeginWrite(ctx, asset); !errors.Is(err, ErrRevisionConflict) {
		t.Fatalf("canceled task accepted a new write: %v", err)
	}
	asset.StorageKey = "task-attempt"
	if err := db.Create(asset).Error; err == nil {
		t.Fatal("canceled task registered an in-flight object")
	}
}

func TestStorageQuotaDirectCancellationRetainsReservation(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := context.Background()
	quota := NewStorageQuotaRepository(db, true)
	intents := NewQuotaUploadIntentRepository(db, quota)
	intent := &model.AssetUploadIntent{UserID: 17, StorageID: 1, StorageKey: "cancelled", StagingKey: "uploads/staging/cancelled", DeclaredSize: 60, ExpiresAt: time.Now().Add(time.Hour)}
	if err := intents.Create(ctx, intent); err != nil {
		t.Fatal(err)
	}
	if err := intents.Cancel(ctx, 23, intent.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign cancellation: %v", err)
	}
	if err := intents.Cancel(ctx, 17, intent.ID); err != nil {
		t.Fatal(err)
	}
	asset := &model.Asset{UserID: 17, StorageID: 1, StorageKey: "cancelled", ByteSize: 60}
	if err := intents.CompleteAsset(ctx, intent.ID, time.Now(), asset); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cancelled object registered: %v", err)
	}
	if snapshot, err := quota.Snapshot(ctx, 17); err != nil || snapshot.ReservedBytes != 60 {
		t.Fatalf("upload may still be in flight: %+v, %v", snapshot, err)
	}
	if candidates, err := intents.ListExpired(ctx, time.Now(), 10); err != nil || len(candidates) != 0 {
		t.Fatalf("expired before write window closed: %+v, %v", candidates, err)
	}
}

func TestStorageQuotaGenerationRetryKeepsOriginalAllowance(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := context.Background()
	quota := NewStorageQuotaRepository(db, true)
	if err := quota.Reserve(ctx, "generation:71", map[uint64]int64{17: 80}); err != nil {
		t.Fatal(err)
	}
	asset := &model.Asset{UserID: 17, StorageID: 1, StorageKey: "failed-generation-write", ByteSize: 90}
	if err := quota.BeginWriteForTask(ctx, asset, 71); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("UPDATE storage_quota_writes SET cleanup_after = now()").Error; err != nil {
		t.Fatal(err)
	}
	writes, err := quota.ClaimExpiredWrites(ctx, 10)
	if err != nil || len(writes) != 1 {
		t.Fatalf("claim failed write: %+v, %v", writes, err)
	}
	for range 2 {
		if err := quota.FinishWriteCleanup(ctx, writes[0]); err != nil {
			t.Fatal(err)
		}
	}
	if snapshot, err := quota.Snapshot(ctx, 17); err != nil || snapshot.ReservedBytes != 80 {
		t.Fatalf("failed write should restore only the original hold once: %+v, %v", snapshot, err)
	}
	if err := db.Exec("UPDATE storage_quota_policies SET default_bytes = 10").Error; err != nil {
		t.Fatal(err)
	}
	asset.StorageKey, asset.ByteSize = "retried-generation-write", 80
	if err := quota.BeginWriteForTask(ctx, asset, 71); err != nil {
		t.Fatalf("the retry should use the original reservation: %v", err)
	}
}

func TestStorageQuotaCollaborativeGenerationUsesProjectOwnerOnly(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	quota := NewStorageQuotaRepository(db, true)
	project := model.CanvasProject{UserID: 23, PayloadJSON: datatypes.JSON(`{}`), CollaborationActive: true, CollaborationEpoch: 1}
	if err := db.Create(&project).Error; err != nil {
		t.Fatal(err)
	}
	viewer := model.CanvasViewer{CanvasID: project.ID, UserID: 17, Role: model.CanvasRoleEditor, CanGenerate: true}
	if err := db.Create(&viewer).Error; err != nil {
		t.Fatal(err)
	}
	limit := int64(79)
	owner := model.StorageQuotaEntitlement{UserID: 23, OverrideBytes: &limit}
	if _, err := quota.SetEntitlement(ctx, 17, owner, "测试项目空间不足"); err != nil {
		t.Fatal(err)
	}
	actorLimit := int64(1)
	if _, err := quota.SetEntitlement(ctx, 23, model.StorageQuotaEntitlement{UserID: 17, OverrideBytes: &actorLimit}, "测试发起者没有足够空间"); err != nil {
		t.Fatal(err)
	}
	gen := NewGenerationTaskRepository(db)
	gen.SetStorageQuota(quota, 80)
	task := model.GenerationTask{UserID: 17, CanvasProjectID: &project.ID, CollaborationEpoch: 1, Kind: model.KindVideo, Status: model.TaskPending,
		InputJSON: datatypes.JSON(`{}`), ConfigSnapshot: datatypes.JSON(`{}`), DeadlineAt: time.Now().Add(time.Hour)}
	if err := db.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	enqueue := func() error {
		return gen.WithTx(ctx, func(tx GenerationTaskTx) error { return tx.EnqueueTask(ctx, &task) })
	}
	if err := enqueue(); !errors.Is(err, ErrStorageProjectQuotaExceeded) {
		t.Fatalf("expected only project-side quota failure: %v", err)
	}
	assertStorageQuotaHolds(t, quota, 23, 0, 0)
	limit, owner.Revision = 80, 1
	if _, err := quota.SetEntitlement(ctx, 17, owner, "测试项目扩容"); err != nil {
		t.Fatal(err)
	}
	if err := enqueue(); err != nil {
		t.Fatal(err)
	}
	assertStorageQuotaHolds(t, quota, 17, 0, 0)
	assertStorageQuotaHolds(t, quota, 23, 80, 0)
	assets, _ := quotaLocalAssetService(t, db, quota)
	input := provider.SaveGeneratedInput{UserID: 17, TaskID: task.ID, OutputKey: "image:0", Kind: "image"}
	var first uint64
	for range 2 {
		input.Body = strings.NewReader("\x89PNG\r\n\x1a\n")
		asset, _, err := assets.SaveGenerated(ctx, input)
		if err != nil || asset.UserID != 23 || (first != 0 && first != asset.ID) {
			t.Fatalf("expected one project-owned output, got %+v, %v", asset, err)
		}
		first = asset.ID
	}
	assertStorageQuotaHolds(t, quota, 17, 0, 0)
	assertStorageQuotaHolds(t, quota, 23, 72, 8)
	if err := NewCanvasShareRepository(db).SetGenerationPermission(ctx, 23, project.ID, 17, false); err != nil {
		t.Fatal(err)
	}
	input.Body = strings.NewReader("\x89PNG\r\n\x1a\n")
	if asset, _, err := assets.SaveGenerated(ctx, input); asset != nil || !errors.Is(err, ErrCanvasCollaborationSession) {
		t.Fatalf("revoked editor recovered a project output: %+v, %v", asset, err)
	}
}

func assertStorageQuotaHolds(t *testing.T, quota *StorageQuotaRepository, userID uint64, reserved, used int64) {
	t.Helper()
	if snapshot, err := quota.Snapshot(t.Context(), userID); err != nil || snapshot.ReservedBytes != reserved || snapshot.UsedBytes != used {
		t.Fatalf("unexpected storage usage for %d: %+v, %v", userID, snapshot, err)
	}
}

func TestStorageQuotaCollaborativeUploadChargesProjectOwner(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	quota := NewStorageQuotaRepository(db, true)
	assets, _ := quotaLocalAssetService(t, db, quota)
	_, canvas, owner, editor, viewer, project := seedCollaborationFixture(t, db, imageCollaborationFixture)
	shares := NewCanvasShareRepository(db)
	if err := shares.GrantRole(ctx, owner, project.ID, editor, model.CanvasRoleEditor); err != nil {
		t.Fatal(err)
	}
	if err := shares.Grant(ctx, owner, project.ID, viewer); err != nil {
		t.Fatal(err)
	}
	svc := service.NewCanvasCollaborationService(canvas, shares, nil, true).WithMediaDrafts(assets).WithMediaImports(assets)
	upload := func(actor, epoch uint64) (*model.AssetView, error) {
		return svc.UploadProjectMedia(ctx, actor, project.ID, epoch, service.UploadInput{
			FileName: "frame.png", Body: strings.NewReader("\x89PNG\r\n\x1a\n"), Size: 8,
		})
	}
	if view, err := upload(viewer, project.CollaborationEpoch); err == nil || view != nil {
		t.Fatalf("viewer uploaded to the project: %+v, %v", view, err)
	}
	if view, err := upload(editor, project.CollaborationEpoch+1); err == nil || view != nil {
		t.Fatalf("stale session uploaded to the project: %+v, %v", view, err)
	}
	view, err := upload(editor, project.CollaborationEpoch)
	if err != nil {
		t.Fatal(err)
	}
	change := collaborationEdit(project, "attach-upload", "data.assetId", fmt.Sprintf(`%q`, fmt.Sprint(view.ID)))
	if result, err := svc.Commit(ctx, editor, project.ID, change); err != nil || len(result.Changes) != 1 {
		t.Fatalf("upload did not attach to the editor's project: %+v, %v", result, err)
	}
	assertStorageQuotaHolds(t, quota, editor, 0, 0)
	assertStorageQuotaHolds(t, quota, owner, 0, 8)
}

func TestStorageQuotaGeneratedOutputReplayUsesSameAsset(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	quota := NewStorageQuotaRepository(db, true)
	local, err := storage.NewLocal(config.LocalStorage{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	stores := quotaTestRegistry{store: local}
	assets := service.NewAssetService(NewAssetRepository(db), stores, config.Storage{})
	assets.SetQuotaWrites(quota)
	if err := quota.Reserve(ctx, "generation:73", map[uint64]int64{17: 8}); err != nil {
		t.Fatal(err)
	}
	input := provider.SaveGeneratedInput{UserID: 17, TaskID: 73, OutputKey: "image:0", Kind: "image", Body: strings.NewReader("\x89PNG\r\n\x1a\n")}
	first, _, err := assets.SaveGenerated(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	replay, _, err := assets.SaveGenerated(ctx, input)
	if err != nil || replay.ID != first.ID {
		t.Fatalf("failed to reuse the original asset: %+v, %v", replay, err)
	}
	if snapshot, err := quota.Snapshot(ctx, 17); err != nil || snapshot.UsedBytes != 8 || snapshot.ReservedBytes != 0 {
		t.Fatalf("duplicate settlement: %+v, %v", snapshot, err)
	}
}

func TestStorageQuotaCompensationPreservesRegisteredObject(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	quota := NewStorageQuotaRepository(db, true)
	assets, local := quotaLocalAssetService(t, db, quota)
	asset := &model.Asset{UserID: 17, StorageID: 1, StorageKey: "copies/registered", ByteSize: 4}
	if err := quota.BeginWrite(ctx, asset); err != nil {
		t.Fatal(err)
	}
	if err := local.Put(ctx, asset.StorageKey, strings.NewReader("data"), 4, ""); err != nil {
		t.Fatal(err)
	}
	if err := NewAssetRepository(db).Create(ctx, asset); err != nil {
		t.Fatal(err)
	}
	assets.DiscardCopies(ctx, []*model.Asset{asset})
	if err := assets.DeleteStagedObject(ctx, asset.StorageID, asset.StorageKey); err != nil {
		t.Fatal(err)
	}
	body, err := local.Open(ctx, asset.StorageKey)
	if err != nil {
		t.Fatalf("compensation removed a registered object: %v", err)
	}
	_ = body.Close()
}

func TestStorageQuotaCleansExpiredLegacyUploadIntents(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	quota := NewStorageQuotaRepository(db, true)
	assets, local := quotaLocalAssetService(t, db, quota)
	intents := NewQuotaUploadIntentRepository(db, quota)
	assets.SetUploadIntents(intents)
	for _, registered := range []bool{false, true} {
		key := fmt.Sprintf("legacy/%t.txt", registered)
		intent := model.AssetUploadIntent{
			UserID: 17, StorageID: 1, StorageKey: key, DeclaredSize: 4, ExpiresAt: time.Now().Add(-2 * time.Hour),
		}
		if err := NewUploadIntentRepository(db).Create(ctx, &intent); err != nil {
			t.Fatal(err)
		}
		if err := local.Put(ctx, key, strings.NewReader("data"), 4, "text/plain"); err != nil {
			t.Fatal(err)
		}
		if registered {
			insertUsageAsset(t, db, model.Asset{UserID: 17, StorageID: 1, StorageKey: key, ByteSize: 4})
		}
	}
	if count, err := assets.CleanupUploads(ctx, 10); err != nil || count != 2 {
		t.Fatalf("legacy cleanup: %d, %v", count, err)
	}
	if _, err := local.Stat(ctx, "legacy/false.txt"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("unregistered legacy object remains: %v", err)
	}
	if _, err := local.Stat(ctx, "legacy/true.txt"); err != nil {
		t.Fatalf("registered legacy object was lost: %v", err)
	}
	if count, err := assets.CleanupUploads(ctx, 10); err != nil || count != 0 {
		t.Fatalf("legacy cleanup selected previously handled intents: %d, %v", count, err)
	}
}

func TestStorageQuotaCopyChecksLocalObjectSize(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	quota := NewStorageQuotaRepository(db, true)
	assets, local := quotaLocalAssetService(t, db, quota)
	const key = "copies/historical.png"
	if err := local.Put(ctx, key, strings.NewReader("data"), 4, "image/png"); err != nil {
		t.Fatal(err)
	}
	source := &model.Asset{UserID: 17, StorageID: 1, StorageKey: key, MimeType: "image/png", ByteSize: 2}
	record := func(uint64, string) error { return nil }
	if _, err := assets.StageCanvasAsset(ctx, source, 23, record); !errors.Is(err, service.ErrAssetUnreadable) {
		t.Fatalf("copy succeeded with mismatched metadata: %v", err)
	}
	source.ByteSize = 0
	copied, err := assets.StageCanvasAsset(ctx, source, 23, record)
	if err != nil || copied.ByteSize != 4 {
		t.Fatalf("copy should measure the historical local object: %+v, %v", copied, err)
	}
	if snapshot, err := quota.Snapshot(ctx, 23); err != nil || snapshot.ReservedBytes != 4 {
		t.Fatalf("copy did not reserve the actual size: %+v, %v", snapshot, err)
	}
}

func TestStorageQuotaCanvasDeliveryEnforcesRecipientCapacityWithoutSenderList(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	quota := NewStorageQuotaRepository(db, true)
	assets, local := quotaLocalAssetService(t, db, quota)
	emails := map[uint64]string{17: "sender@example.test", 23: "recipient@example.test"}
	for id, email := range emails {
		if err := db.Model(&model.User{}).Where("id = ?", id).Updates(map[string]any{"email": email, "status": model.UserStatusActive}).Error; err != nil {
			t.Fatal(err)
		}
	}
	source := model.Asset{UserID: 17, StorageID: 1, StorageKey: "canvas/source.png", ByteSize: 4, Kind: "image", MimeType: "image/png"}
	if err := db.Create(&source).Error; err != nil {
		t.Fatal(err)
	}
	if err := local.Put(ctx, source.StorageKey, strings.NewReader("data"), source.ByteSize, source.MimeType); err != nil {
		t.Fatal(err)
	}
	project := model.CanvasProject{UserID: 17, Revision: 1, Title: "delivery", CoverAssetID: source.ID, PayloadJSON: datatypes.JSON(`{"nodes":[],"edges":[]}`)}
	if err := db.Create(&project).Error; err != nil {
		t.Fatal(err)
	}
	sharing := service.NewCanvasShareService(NewCanvasShareRepository(db), assets, nil)
	if err := sharing.Share(ctx, 17, project.ID, model.CanvasShareReq{Email: emails[23], Mode: "view"}); err != nil {
		t.Fatal(err)
	}
	request := model.CanvasShareReq{Email: emails[23], Mode: "copy", Revision: project.Revision, RequestKey: "copy-project"}
	assertCanvasDeliveryCapacity(t, db, quota, sharing, project.ID, request, source.ByteSize)
}

func assertCanvasDeliveryCapacity(t *testing.T, db *gorm.DB, quota *StorageQuotaRepository, sharing *service.CanvasShareService, projectID uint64, request model.CanvasShareReq, size int64) {
	t.Helper()
	ctx := t.Context()
	limit := size - 1
	if err := db.Exec("UPDATE storage_quota_policies SET default_bytes = ?", limit).Error; err != nil {
		t.Fatal(err)
	}
	err := sharing.Share(ctx, 17, projectID, request)
	var business *errcode.Error
	if !errors.As(err, &business) || business.Code != errcode.ErrProjectStorageQuotaExceeded.Code {
		t.Fatalf("recipient quota must block delivery: %v", err)
	}
	if business.Data != nil {
		t.Fatalf("delivery error exposed another account's quota: %+v", business.Data)
	}
	if current, err := quota.Snapshot(ctx, 23); err != nil || current.UsedBytes != 0 || current.ReservedBytes != 0 {
		t.Fatalf("failed delivery or view share changed recipient occupancy: %+v, %v", current, err)
	}
	if err := db.Exec("UPDATE storage_quota_policies SET default_bytes = ?", size).Error; err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := sharing.Share(ctx, 17, projectID, request); err != nil {
			t.Fatal(err)
		}
	}
	for _, owner := range []uint64{17, 23} {
		if current, err := quota.Snapshot(ctx, owner); err != nil || current.UsedBytes != size || current.ReservedBytes != 0 || current.AssetCount != 1 {
			t.Fatalf("delivery must leave one independent asset per owner: %d, %+v, %v", owner, current, err)
		}
	}
}

func TestStorageQuotaCopyRejectsSizeChangesAfterMeasurement(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := t.Context()
	quota := NewStorageQuotaRepository(db, true)
	_, local := quotaLocalAssetService(t, db, quota)
	assets := service.NewAssetService(NewAssetRepository(db), quotaTestRegistry{store: quotaChangingCopyStore{local}}, config.Storage{})
	assets.SetQuotaWrites(quota)
	const key = "copies/changed.png"
	if err := local.Put(ctx, key, strings.NewReader("data"), 4, "image/png"); err != nil {
		t.Fatal(err)
	}
	source := &model.Asset{UserID: 17, StorageID: 1, StorageKey: key, MimeType: "image/png", ByteSize: 4}
	var targetKey string
	if _, err := assets.StageCanvasAsset(ctx, source, 23, func(_ uint64, key string) error {
		targetKey = key
		return nil
	}); !errors.Is(err, service.ErrAssetUnreadable) {
		t.Fatalf("copied object size differed from the reservation: %v", err)
	}
	queued := db.Exec(`UPDATE storage_quota_writes SET cleanup_after = clock_timestamp()
		WHERE storage_key = ? AND cleanup_after <= clock_timestamp() + interval '5 minutes'`, targetKey)
	if queued.Error != nil || queued.RowsAffected != 1 {
		t.Fatalf("failed copy did not queue early cleanup: %v", queued.Error)
	}
	if err := assets.CleanupQuotaWrites(ctx, 10); err != nil {
		t.Fatal(err)
	}
	if _, err := local.Stat(ctx, targetKey); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("invalid copy still exists: %v", err)
	}
	if snapshot, err := quota.Snapshot(ctx, 23); err != nil || snapshot.ReservedBytes != 0 {
		t.Fatalf("failed copy retained its reservation: %+v, %v", snapshot, err)
	}
}

type quotaChangingCopyStore struct{ *storage.LocalStorage }

func (s quotaChangingCopyStore) Copy(ctx context.Context, _, dstKey string) error {
	return s.Put(ctx, dstKey, strings.NewReader("changed"), 7, "image/png")
}

func quotaLocalAssetService(t *testing.T, db *gorm.DB, quota *StorageQuotaRepository) (*service.AssetService, *storage.LocalStorage) {
	t.Helper()
	local, err := storage.NewLocal(config.LocalStorage{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	assets := service.NewAssetService(NewAssetRepository(db), quotaTestRegistry{store: local}, config.Storage{})
	assets.SetQuotaWrites(quota)
	return assets, local
}

type quotaTestRegistry struct{ store storage.Storage }

func (r quotaTestRegistry) Default(context.Context) (*storage.Handle, error) {
	return &storage.Handle{ID: 1, Storage: r.store}, nil
}

func (r quotaTestRegistry) Get(ctx context.Context, id uint64) (*storage.Handle, error) {
	if id != 1 {
		return nil, storage.ErrStorageNotFound
	}
	return r.Default(ctx)
}

func TestStorageQuotaPermissionRoutes(t *testing.T) {
	db := storageQuotaDB(t)
	for id, role := range map[uint64]string{17: model.RoleAdmin, 23: model.RoleUser, 41: model.RoleSuperAdmin} {
		user := model.User{BaseModel: model.BaseModel{ID: id}, Username: fmt.Sprintf("quota-user-%d", id), Email: fmt.Sprintf("u%d@example.test", id), Role: role, Status: model.UserStatusActive}
		if err := db.Save(&user).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Exec(`UPDATE storage_quota_policies SET plans = '{"pro":{"name":"专业版","bytes":"1024"}}'`).Error; err != nil {
		t.Fatal(err)
	}
	quota := NewStorageQuotaRepository(db, false)
	call := storageHTTP(t, db, quota)
	grantExpiry := time.Now().UTC().Add(time.Hour).Format(time.RFC3339)
	grant := fmt.Sprintf(`{"revision":0,"plan_key":"pro","override_bytes":"1024","grant_bytes":"1024","grant_expires_at":%q,"reason":"管理员调整套餐与临时扩容"}`, grantExpiry)
	for _, example := range []struct {
		method, path, body string
		userID             uint64
		status             int
	}{
		{"GET", "/me/storage", "", 0, http.StatusUnauthorized},
		{"GET", "/me/storage?user_id=41", "", 23, http.StatusOK},
		{"GET", "/admin/storage-policies", "", 23, http.StatusForbidden},
		{"PUT", "/admin/storage-policies/draft", `{}`, 17, http.StatusForbidden},
		{"GET", "/admin/users/23/storage", "", 23, http.StatusForbidden},
		{"PUT", "/admin/users/23/storage", grant, 23, http.StatusForbidden},
		{"GET", "/admin/users/23/storage", "", 17, http.StatusOK},
		{"PUT", "/admin/users/23/storage", grant, 17, http.StatusOK},
		{"GET", "/admin/users/23/storage/audit", "", 17, http.StatusOK},
		{"PUT", "/admin/users/23/storage", `{"revision":1,"plan_key":"pro","override_bytes":"2048","grant_bytes":"0","reason":"超管调整额度并取消临时扩容"}`, 41, http.StatusOK},
		{"PUT", "/admin/users/23/storage/delegation", `{"admin_id":17,"enabled":true,"reason":"批准"}`, 41, http.StatusNotFound},
		{"GET", "/me/storage/copy-senders", "", 23, http.StatusNotFound},
		{"POST", "/me/storage/copy-senders", `{"email":"u17@example.test"}`, 23, http.StatusNotFound},
		{"DELETE", "/me/storage/copy-senders/17", "", 23, http.StatusNotFound},
	} {
		if got := call(example.method, example.path, example.userID, example.body); got.Code != example.status {
			t.Fatalf("%s %s: %d %s", example.method, example.path, got.Code, got.Body.String())
		}
	}
	checkStorageSnapshotRoutes(t, call)
}

func checkStorageSnapshotRoutes(t *testing.T, call func(string, string, uint64, string) *httptest.ResponseRecorder) {
	t.Helper()
	var personal struct {
		Data struct {
			Limit     string    `json:"limit_bytes"`
			CheckedAt time.Time `json:"checked_at"`
		} `json:"data"`
	}
	var admin struct {
		Data struct {
			Quota json.RawMessage `json:"quota"`
		} `json:"data"`
	}
	started := time.Now().Add(-time.Second)
	response := call("GET", "/me/storage?user_id=41", 23, "")
	if err := json.Unmarshal(response.Body.Bytes(), &personal); err != nil || personal.Data.Limit != "2048" || personal.Data.CheckedAt.Before(started) {
		t.Fatalf("personal quota must include its snapshot time and use the authenticated owner: %s, %v", response.Body, err)
	}
	response = call("GET", "/admin/users/23/storage", 17, "")
	if err := json.Unmarshal(response.Body.Bytes(), &admin); err != nil {
		t.Fatal(err)
	}
	previous := personal.Data.CheckedAt
	personal.Data.CheckedAt = time.Time{}
	personal.Data.Limit = ""
	if err := json.Unmarshal(admin.Data.Quota, &personal.Data); err != nil || personal.Data.Limit != "2048" || personal.Data.CheckedAt.Before(previous) {
		t.Fatalf("admin quota must include a matching limit and its snapshot time: %s, %v", response.Body, err)
	}
}

func TestStorageQuotaAdminListFiltersBeforePagination(t *testing.T) {
	db := storageQuotaDB(t)
	ctx := context.Background()
	quota := NewStorageQuotaRepository(db, false)
	for id, role := range map[uint64]string{17: model.RoleAdmin, 23: model.RoleUser, 41: model.RoleSuperAdmin, 42: model.RoleUser, 43: model.RoleUser} {
		user := model.User{BaseModel: model.BaseModel{ID: id}, Username: fmt.Sprintf("list-user-%d", id), Email: fmt.Sprintf("list%d@example.test", id), Role: role, Status: model.UserStatusActive}
		if err := db.Save(&user).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Exec("UPDATE storage_quota_policies SET default_bytes = 100").Error; err != nil {
		t.Fatal(err)
	}
	insertUsageAsset(t, db, model.Asset{UserID: 23, StorageID: 1, StorageKey: "large", ByteSize: 90})
	insertUsageAsset(t, db, model.Asset{UserID: 42, StorageID: 1, StorageKey: "small", ByteSize: 10})
	insertUsageAsset(t, db, model.Asset{UserID: 43, StorageID: 1, StorageKey: "oversized", ByteSize: 120})
	if err := quota.Reserve(ctx, "upload:list", map[uint64]int64{23: 20}); err != nil {
		t.Fatal(err)
	}
	expires := time.Now().Add(time.Hour)
	if _, err := quota.SetEntitlement(ctx, 41, model.StorageQuotaEntitlement{UserID: 42, GrantBytes: 10, GrantExpiresAt: &expires}, "grant for list"); err != nil {
		t.Fatal(err)
	}
	call := storageHTTP(t, db, quota)
	for _, example := range []struct {
		query string
		actor uint64
		total int64
		first uint64
		limit string
	}{
		{"sort=storage_used", 41, 3, 43, "100"},
		{"sort=storage_used&page=2", 41, 3, 23, "100"},
		{"storage_filter=over_limit&sort=storage_used", 41, 2, 43, "100"},
		{"storage_filter=over_limit&sort=storage_used", 17, 2, 43, "100"},
		{"storage_filter=grant_active", 41, 1, 42, "110"},
		{"sort=grant_expiry", 41, 3, 42, "110"},
		{"storage_filter=grant_active", 17, 1, 42, "110"},
		{"sort=grant_expiry", 17, 3, 42, "110"},
		{"sort=storage_used", 17, 3, 43, "100"},
		{"", 41, 3, 43, "100"},
	} {
		response := call("GET", "/admin/users?role=user&page_size=1&"+example.query, example.actor, "")
		var result struct {
			Data struct {
				Total int64 `json:"total"`
				List  []struct {
					model.AdminUserListItem
					Quota *struct {
						LimitBytes string    `json:"limit_bytes"`
						CheckedAt  time.Time `json:"checked_at"`
					} `json:"storage_quota"`
				} `json:"list"`
			} `json:"data"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil || response.Code != http.StatusOK || result.Data.Total != example.total || len(result.Data.List) != 1 || result.Data.List[0].ID != example.first {
			t.Errorf("%s as %d: got %d %s, %v", example.query, example.actor, response.Code, response.Body.String(), err)
			continue
		}
		quota := result.Data.List[0].Quota
		if quota == nil || quota.LimitBytes != example.limit || quota.CheckedAt.IsZero() {
			t.Errorf("%s as %d: want effective limit %s and timestamp, got %+v", example.query, example.actor, example.limit, quota)
		}
	}
}

func TestStorageQuotaInventoryRespectsOwnershipAndRedactsAdmin(t *testing.T) {
	db := storageQuotaDB(t)
	for id, role := range map[uint64]string{17: model.RoleAdmin, 23: model.RoleUser, 41: model.RoleSuperAdmin} {
		user := model.User{BaseModel: model.BaseModel{ID: id}, Username: fmt.Sprintf("inventory-user-%d", id), Email: fmt.Sprintf("inventory%d@example.test", id), Role: role, Status: model.UserStatusActive}
		if err := db.Save(&user).Error; err != nil {
			t.Fatal(err)
		}
	}
	for _, asset := range []model.Asset{
		{UserID: 23, StorageID: 1, StorageKey: "inventory-video", Kind: "video", Source: "upload", FileName: "owner-only.mp4", ByteSize: 150},
		{UserID: 23, StorageID: 1, StorageKey: "inventory-image", Kind: "image", Source: "generated", FileName: "picture.png", ByteSize: 300},
		{UserID: 23, StorageID: 1, StorageKey: "inventory-small", Kind: "video", Source: "upload", ByteSize: 10},
		{UserID: 23, StorageID: 1, StorageKey: "inventory-external", Kind: "video", Source: "upload", PublicURL: "https://example.test/file", ByteSize: 400},
		{UserID: 17, StorageID: 1, StorageKey: "inventory-other", Kind: "video", Source: "upload", FileName: "other.mp4", ByteSize: 999},
	} {
		insertUsageAsset(t, db, asset)
	}
	call := storageHTTP(t, db, NewStorageQuotaRepository(db, false))
	for _, example := range []struct {
		path            string
		actor           uint64
		status          int
		present, absent string
	}{
		{"/me/storage/assets?kind=video&source=upload&min_bytes=100&user_id=17", 23, http.StatusOK, `"file_name":"owner-only.mp4"`, "other.mp4"},
		{"/me/storage/assets?kind=video&source=upload&min_bytes=100", 23, http.StatusOK, `"byte_size":"150"`, `"byte_size":"400"`},
		{"/admin/users/23/storage/assets", 17, http.StatusOK, `"byte_size":"300"`, "file_name"},
		{"/admin/users/23/storage/assets", 41, http.StatusOK, `"byte_size":"300"`, "file_name"},
	} {
		response := call("GET", example.path, example.actor, "")
		body := response.Body.String()
		if response.Code != example.status || !strings.Contains(body, example.present) || strings.Contains(body, example.absent) {
			t.Errorf("%s as %d: got %d %s", example.path, example.actor, response.Code, body)
		}
	}
}

func TestStorageBucketBudgetRoutes(t *testing.T) {
	db := storageQuotaDB(t)
	for id, role := range map[uint64]string{17: model.RoleAdmin, 23: model.RoleUser, 41: model.RoleSuperAdmin} {
		user := model.User{BaseModel: model.BaseModel{ID: id}, Username: fmt.Sprintf("budget-user-%d", id), Role: role, Status: model.UserStatusActive}
		if err := db.Save(&user).Error; err != nil {
			t.Fatal(err)
		}
	}
	const path = "/admin/storages/1"
	call := storageHTTP(t, db, NewStorageQuotaRepository(db, false))
	for _, example := range []struct {
		actor uint64
		body  string
		want  int
	}{
		{23, `{"version":1,"budget_bytes":"107374182400"}`, http.StatusForbidden},
		{17, `{"version":1,"budget_bytes":"107374182400"}`, http.StatusForbidden},
		{41, `{"version":1}`, http.StatusBadRequest},
		{41, `{"version":1,"budget_bytes":"-1"}`, http.StatusBadRequest},
		{41, `{"version":1,"budget_bytes":"9223372036854775808"}`, http.StatusBadRequest},
		{41, `{"version":1,"budget_bytes":"107374182400"}`, http.StatusOK},
		{41, `{"version":1,"budget_bytes":"0"}`, http.StatusConflict},
	} {
		if response := call("PUT", path+"/budget", example.actor, example.body); response.Code != example.want {
			t.Fatalf("actor %d: want %d, got %d %s", example.actor, example.want, response.Code, response.Body)
		}
	}
	for _, example := range []struct{ clear, budget string }{{"", "107374182400"}, {`{"version":2,"budget_bytes":"0"}`, "0"}} {
		if example.clear != "" {
			if response := call("PUT", path+"/budget", 41, example.clear); response.Code != http.StatusOK {
				t.Fatalf("clear: %s", response.Body)
			}
		}
		response := call("GET", path, 17, "")
		if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"budget_bytes":"`+example.budget+`"`) {
			t.Fatalf("read budget %s: %d %s", example.budget, response.Code, response.Body)
		}
	}
}

func storageHTTP(t *testing.T, db *gorm.DB, quota *StorageQuotaRepository, registries ...service.StoreRegistry) func(string, string, uint64, string) *httptest.ResponseRecorder {
	t.Helper()
	var stores service.StoreRegistry
	if len(registries) > 0 {
		stores = registries[0]
	}
	const jwtKey = "storage-test-secret-storage-test-secret"
	state := func(ctx context.Context, id uint64) (*middleware.UserState, error) {
		var user model.User
		err := db.WithContext(ctx).First(&user, id).Error
		return &middleware.UserState{Role: user.Role, Status: user.Status, TokenVersion: user.TokenVersion}, err
	}
	engine := router.New("test", jwtKey, router.Handlers{Health: &handler.HealthHandler{},
		AdminUser:        handler.NewAdminUserHandler(service.NewAdminUserService(NewUserRepository(db), nil, service.NewSettingsService(NewSystemSettingRepository(db), nil))),
		AdminStorage:     handler.NewAdminStorageHandler(service.NewStorageConfigService(NewStorageConfigRepository(db), nil, nil, nil, config.Storage{})),
		StorageQuota:     handler.NewStorageQuotaHandler(service.NewStorageQuotaService(quota)),
		StorageLifecycle: handler.NewStorageLifecycleHandler(service.NewStorageLifecycleService(NewStorageLifecycleRepository(db), stores)),
		UserState:        state, AdminRole: func(ctx context.Context, id uint64) (string, error) {
			user, err := state(ctx, id)
			return user.Role, err
		}})
	return func(method, path string, userID uint64, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "/api/v1"+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		if userID > 0 {
			token, _, err := utils.GenerateToken(uint(userID), "quota-test", 0, jwtKey, "test", 1)
			if err != nil {
				t.Fatal(err)
			}
			req.Header.Set("Authorization", "Bearer "+token)
		}
		response := httptest.NewRecorder()
		engine.ServeHTTP(response, req)
		return response
	}
}
