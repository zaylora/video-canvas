package repository

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"slices"

	"gorm.io/gorm"

	"video-canvas/internal/model"
)

const lifecycleExistingItem = `SELECT a.id AS asset_id, a.user_id, a.storage_id, a.byte_size, a.created_at,
	COALESCE(i.state,'active') AS state, COALESCE(i.updated_at,a.created_at) AS updated_at, p.revision AS policy_revision,
	` + lifecycleReason + ` AS reason ` + lifecycleAssets + ` WHERE a.id=? AND p.pilot_user_id=a.user_id AND p.include_existing
	AND a.created_at < p.starts_at AND (i.asset_id IS NULL OR i.state IN ('restored','notified','trashed'))`

// PrepareBatch saves a bounded, point-in-time snapshot for operator review.
func (r *StorageLifecycleRepository) PrepareBatch(ctx context.Context, actor uint64, kind string, ids []uint64) (batch model.StorageLifecycleBatch, err error) {
	ids = slices.Clone(ids)
	slices.Sort(ids)
	ids = slices.Compact(ids)
	err = r.WithTx(ctx, func(tx *gorm.DB) error {
		policy, err := lifecyclePolicy(tx, "FOR SHARE")
		if err != nil {
			return err
		}
		if len(ids) == 0 || len(ids) > 100 {
			return ErrStorageLifecycleConflict
		}
		items, err := lifecycleBatchItems(tx, kind, ids)
		if err != nil {
			return err
		}
		snapshot, err := json.Marshal(items)
		if err != nil {
			return err
		}
		if err := tx.Raw(`INSERT INTO storage_lifecycle_batches (id,actor_id,policy_revision,kind,snapshot) VALUES (?,?,?,?,?::jsonb)
			RETURNING id,policy_revision,kind,created_at,expires_at`, rand.Text(), actor, policy.Revision, kind, string(snapshot)).Scan(&batch).Error; err != nil {
			return err
		}
		batch.Items = items
		return nil
	})
	return batch, err
}

func lifecycleBatchItems(tx *gorm.DB, kind string, ids []uint64) ([]model.StorageLifecycleItem, error) {
	items := make([]model.StorageLifecycleItem, 0, len(ids))
	for _, id := range ids {
		var item model.StorageLifecycleItem
		var err error
		switch kind {
		case "existing":
			err = tx.Raw(lifecycleExistingItem, id).Scan(&item).Error
			if err == nil && item.Reason != "candidate" && item.Reason != "retention" && item.Reason != "trashed" {
				return nil, ErrStorageLifecycleConflict
			}
		case "delete", "retry":
			item, err = lifecycleItem(tx, id)
			if err == nil && (kind == "delete" && item.State != "trashed" || kind == "retry" && item.State != "deleting") {
				return nil, ErrStorageLifecycleConflict
			}
		default:
			return nil, ErrStorageLifecycleConflict
		}
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, nil
}

// ConfirmBatch atomically revalidates the snapshot and records the accepted operations.
func (r *StorageLifecycleRepository) ConfirmBatch(ctx context.Context, actor uint64, id string) (applied int, err error) {
	err = r.WithTx(ctx, func(tx *gorm.DB) error {
		if err := lockLifecycleReferences(tx); err != nil {
			return err
		}
		policy, err := lifecyclePolicy(tx, "FOR NO KEY UPDATE")
		if err != nil {
			return err
		}
		var stored struct {
			model.StorageLifecycleBatch
			Expired bool
		}
		if err := tx.Raw(`SELECT *, expires_at < clock_timestamp() AS expired FROM storage_lifecycle_batches WHERE id=? AND actor_id=? FOR UPDATE`, id, actor).
			Scan(&stored).Error; err != nil {
			return err
		}
		if stored.ConfirmedAt != nil {
			applied = stored.Applied
			return nil
		}
		if stored.ID == "" || stored.Expired || stored.PolicyRevision != policy.Revision {
			return ErrStorageLifecycleConflict
		}
		if err := json.Unmarshal(stored.Snapshot, &stored.Items); err != nil {
			return err
		}
		applied, err = applyLifecycleBatch(tx, actor, stored.StorageLifecycleBatch, policy)
		if err != nil {
			return err
		}
		return tx.Exec(`UPDATE storage_lifecycle_batches SET confirmed_at=clock_timestamp(),applied=? WHERE id=?`, applied, id).Error
	})
	return applied, err
}

func applyLifecycleBatch(tx *gorm.DB, actor uint64, batch model.StorageLifecycleBatch, policy model.StorageLifecyclePolicy) (int, error) {
	applied := 0
	for _, item := range batch.Items {
		accepted, err := applyLifecycleBatchItem(tx, actor, batch, policy, item)
		if err != nil && !errors.Is(err, ErrNotFound) && !errors.Is(err, ErrStorageLifecycleConflict) {
			return 0, err
		}
		if accepted {
			applied++
		}
	}
	return applied, nil
}

func applyLifecycleBatchItem(tx *gorm.DB, actor uint64, batch model.StorageLifecycleBatch, policy model.StorageLifecyclePolicy, snapshot model.StorageLifecycleItem) (bool, error) {
	asset, err := lifecycleAsset(tx, snapshot.UserID, snapshot.AssetID)
	if err != nil {
		return false, err
	}
	if batch.Kind == "existing" {
		current, err := lifecycleBatchItems(tx, batch.Kind, []uint64{asset.ID})
		if err != nil || current[0].Reason != snapshot.Reason {
			return false, err
		}
		err = tx.Exec(`INSERT INTO storage_lifecycle_approvals (asset_id,batch_id,policy_starts_at) VALUES (?,?,?) ON CONFLICT (asset_id)
			DO UPDATE SET batch_id=EXCLUDED.batch_id,policy_starts_at=EXCLUDED.policy_starts_at`, asset.ID, batch.ID, policy.StartsAt).Error
		return err == nil, err
	}
	item, err := lifecycleItem(tx, asset.ID)
	if err != nil || !item.UpdatedAt.Equal(snapshot.UpdatedAt) || item.State != snapshot.State {
		return false, err
	}
	if batch.Kind == "retry" {
		err := retryLifecycleItem(tx, actor, item.AssetID)
		return err == nil, err
	}
	if err := lifecycleAdvance(tx, actor, asset, item, policy, "delete"); err != nil {
		return false, err
	}
	next, err := lifecycleItem(tx, asset.ID)
	return next.State == "deleting", err
}

// Stats summarizes the currently charged cleanup backlog and released space.
func (r *StorageLifecycleRepository) Stats(ctx context.Context, userID uint64) (model.StorageLifecycleStats, error) {
	var stats model.StorageLifecycleStats
	err := r.db.WithContext(ctx).Raw(`SELECT COALESCE(SUM(byte_size) FILTER (WHERE state IN ('trashed','deleting')),0)::bigint AS pending_bytes,
		COUNT(*) FILTER (WHERE state IN ('trashed','deleting')) AS pending_count,
		COUNT(*) FILTER (WHERE state='deleting' AND last_error <> '') AS failed_count,
		COALESCE(SUM(byte_size) FILTER (WHERE state='deleted'),0)::bigint AS released_bytes,
		MIN(COALESCE(notified_at,updated_at)) FILTER (WHERE state IN ('trashed','deleting')) AS oldest_pending
		FROM storage_lifecycle_items WHERE (? = 0 OR user_id = ?)`, userID, userID).Scan(&stats).Error
	return stats, err
}
