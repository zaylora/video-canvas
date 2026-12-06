package repository

import (
	"context"
	"errors"
	"math"
	"strconv"

	"gorm.io/gorm"

	"video-canvas/internal/model"
)

// ErrStorageProjectQuotaExceeded 表示协作项目归属账号的容量不足。
var ErrStorageProjectQuotaExceeded = errors.New("project storage quota exceeded")

func generationStorageKey(taskID uint64) string {
	return "generation:" + strconv.FormatUint(taskID, 10)
}

// SetStorageQuota 启用生成任务提交时的存储预留。
func (r *GenerationTaskRepository) SetStorageQuota(quota *StorageQuotaRepository, outputBytes int64) {
	r.quota, r.quotaOutputBytes = quota, outputBytes
}

func (r *GenerationTaskRepository) reserveGenerationStorage(ctx context.Context, task *model.GenerationTask) error {
	if r.quota == nil || task.Kind == model.KindText {
		return nil
	}
	perOwner := r.quotaOutputBytes
	if perOwner <= 0 {
		perOwner = 2 << 30
	}
	if task.Kind == model.KindAudio {
		perOwner += min(perOwner, math.MaxInt64-perOwner)
	}
	owner, err := r.CanvasGenerationOwner(ctx, task)
	if err != nil {
		return err
	}
	if owner == 0 {
		owner = task.UserID
	}
	if owner != task.UserID {
		if err := r.db.WithContext(ctx).Model(task).UpdateColumn("output_owner_id", owner).Error; err != nil {
			return err
		}
		task.OutputOwnerID = owner
	}
	err = r.quota.reserve(r.db.WithContext(ctx), generationStorageKey(task.ID), map[uint64]int64{owner: perOwner})
	var exceeded *StorageQuotaAccountError
	if errors.As(err, &exceeded) && exceeded.UserID != task.UserID {
		return ErrStorageProjectQuotaExceeded
	}
	return err
}

func (r *StorageQuotaRepository) reserveAssetWrite(tx *gorm.DB, key string, asset *model.Asset, taskID uint64) (storageQuotaCovered, error) {
	request := map[uint64]int64{asset.UserID: asset.ByteSize}
	if taskID == 0 {
		return storageQuotaCovered{}, r.reserve(tx, key, request)
	}
	parentKey := generationStorageKey(taskID)
	parent, err := lockStorageOperation(tx, parentKey)
	if errors.Is(err, ErrNotFound) {
		return storageQuotaCovered{}, r.reserve(tx, key, request)
	}
	if err != nil {
		return storageQuotaCovered{}, err
	}
	if parent.State != "reserved" || parent.Request[asset.UserID] <= 0 {
		return storageQuotaCovered{}, ErrRevisionConflict
	}
	var reserved storageQuotaReservation
	err = tx.First(&reserved, "operation_key = ? AND user_id = ?", parentKey, asset.UserID).Error
	if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
		return storageQuotaCovered{}, err
	}
	covered := storageQuotaCovered{Bytes: min(reserved.Bytes, asset.ByteSize), PolicyID: reserved.PolicyID}
	coverage := map[uint64]storageQuotaCovered{asset.UserID: covered}
	if err := r.reserveWithCoverage(tx, key, request, coverage); err != nil {
		return storageQuotaCovered{}, err
	}
	return covered, consumeGenerationStorage(tx, parentKey, asset.UserID, reserved.Bytes, covered.Bytes)
}

func restoreGenerationStorage(tx *gorm.DB, write model.StorageQuotaWrite) error {
	if write.ParentTaskID == nil || write.ParentBytes == 0 || write.ParentPolicyID == nil {
		return nil
	}
	parent, err := lockStorageOperation(tx, generationStorageKey(*write.ParentTaskID))
	if err != nil || parent.State != "reserved" {
		return err
	}
	return tx.Exec(`INSERT INTO storage_quota_reservations (operation_key, user_id, bytes, policy_id) VALUES (?, ?, ?, ?)
		ON CONFLICT (operation_key, user_id) DO UPDATE SET bytes = storage_quota_reservations.bytes + EXCLUDED.bytes`,
		parent.Key, write.UserID, write.ParentBytes, *write.ParentPolicyID).Error
}

func consumeGenerationStorage(tx *gorm.DB, key string, userID uint64, reserved, actual int64) error {
	if reserved == 0 {
		return nil
	}
	if actual >= reserved {
		return tx.Exec("DELETE FROM storage_quota_reservations WHERE operation_key = ? AND user_id = ?", key, userID).Error
	}
	return tx.Exec("UPDATE storage_quota_reservations SET bytes = bytes - ? WHERE operation_key = ? AND user_id = ?", actual, key, userID).Error
}
