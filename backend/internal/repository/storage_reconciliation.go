package repository

import (
	"context"
	"strconv"

	"gorm.io/gorm"

	"video-canvas/internal/model"
)

// ReconciliationRegistered 分页读取仍占用空间的登记素材。
func (r *StorageLifecycleRepository) ReconciliationRegistered(ctx context.Context, storageID, after uint64, limit int) ([]model.Asset, error) {
	assets := []model.Asset{}
	err := r.db.WithContext(ctx).Raw(`SELECT a.id,a.user_id,a.storage_key,a.byte_size FROM assets a
		WHERE a.storage_id=? AND a.id>? AND a.storage_key<>'' AND a.public_url=''
		AND NOT EXISTS (SELECT 1 FROM storage_lifecycle_items i WHERE i.asset_id=a.id AND i.state='deleting'
			AND (i.last_error IS DISTINCT FROM 'object_missing_unverified' OR i.lease_token IS NOT NULL))
		ORDER BY a.id LIMIT ?`, storageID, after, limit).Scan(&assets).Error
	return assets, err
}

// ReconciliationTracked 查询已登记或仍在写入的云端对象。
func (r *StorageLifecycleRepository) ReconciliationTracked(ctx context.Context, storageID uint64, keys []string) ([]string, error) {
	tracked := []string{}
	if len(keys) == 0 {
		return tracked, nil
	}
	err := r.db.WithContext(ctx).Raw(`SELECT storage_key FROM assets WHERE storage_id=? AND storage_key IN ?
		UNION SELECT storage_key FROM asset_upload_intents WHERE storage_id=? AND storage_key IN ? AND completed_at IS NULL
		UNION SELECT staging_key FROM asset_upload_intents WHERE storage_id=? AND staging_key IN ? AND completed_at IS NULL
		UNION SELECT storage_key FROM storage_quota_writes WHERE storage_id=? AND storage_key IN ? AND cleaned_at IS NULL
		UNION SELECT storage_key FROM canvas_delivery_stages WHERE storage_id=? AND storage_key IN ?
		UNION SELECT storage_key FROM canvas_media_drafts WHERE storage_id=? AND storage_key IN ?`,
		storageID, keys, storageID, keys, storageID, keys, storageID, keys, storageID, keys, storageID, keys).Scan(&tracked).Error
	return tracked, err
}

// SaveReconciliation 在同一事务保存扫描和发现的异常。
func (r *StorageLifecycleRepository) SaveReconciliation(ctx context.Context, actor uint64, request model.StorageReconciliationScan, version int,
	result model.StorageReconciliationResult, findings []model.StorageReconciliationFinding, healthy []string) (model.StorageReconciliationResult, error) {
	err := r.WithTx(ctx, func(tx *gorm.DB) error {
		lockKey := "storage-reconciliation:" + strconv.FormatUint(request.StorageID, 10)
		if err := tx.Exec(`SELECT pg_advisory_xact_lock(hashtextextended(?, 0))`, lockKey).Error; err != nil {
			return err
		}
		if err := tx.Raw(`INSERT INTO storage_reconciliation_scans(storage_id,config_version,actor_id,direction,scan_cursor,next_cursor,checked,version_status)
			VALUES (?,?,?,?,?,?,?,?) RETURNING id`, request.StorageID, version, actor, request.Direction, request.Cursor,
			result.NextCursor, result.Checked, result.VersionStatus).Scan(&result.ScanID).Error; err != nil {
			return err
		}
		if err := resolveReconciliation(tx, request, result, healthy, findings); err != nil {
			return err
		}
		for _, finding := range findings {
			if err := saveReconciliationFinding(tx, request.StorageID, result.ScanID, finding); err != nil {
				return err
			}
		}
		return nil
	})
	return result, err
}

func resolveReconciliation(tx *gorm.DB, request model.StorageReconciliationScan, result model.StorageReconciliationResult, healthy []string, findings []model.StorageReconciliationFinding) error {
	kinds := []string{"missing", "size_mismatch", "visibility_unknown"}
	if request.Direction == "remote" {
		kinds = []string{"orphan"}
	} else if err := resolveSupersededFindings(tx, request.StorageID, findings); err != nil {
		return err
	}
	if err := resolveObjectFindings(tx, request.StorageID, healthy, kinds); err != nil {
		return err
	}
	if result.VersionStatus == "unversioned" {
		return tx.Exec(`UPDATE storage_reconciliation_findings SET resolved_at=clock_timestamp() WHERE storage_id=?
			AND kind='versioning' AND resolved_at IS NULL`, request.StorageID).Error
	}
	return nil
}

func resolveSupersededFindings(tx *gorm.DB, storageID uint64, findings []model.StorageReconciliationFinding) error {
	var missing, mismatched []string
	for _, finding := range findings {
		switch finding.Kind {
		case "missing":
			missing = append(missing, finding.ObjectKey)
		case "size_mismatch":
			mismatched = append(mismatched, finding.ObjectKey)
		}
	}
	if err := resolveObjectFindings(tx, storageID, missing, []string{"size_mismatch", "visibility_unknown"}); err != nil {
		return err
	}
	return resolveObjectFindings(tx, storageID, mismatched, []string{"missing", "visibility_unknown"})
}

func resolveObjectFindings(tx *gorm.DB, storageID uint64, keys, kinds []string) error {
	if len(keys) == 0 {
		return nil
	}
	return tx.Exec(`UPDATE storage_reconciliation_findings SET resolved_at=clock_timestamp() WHERE storage_id=?
		AND object_key IN ? AND kind IN ? AND resolved_at IS NULL`, storageID, keys, kinds).Error
}

func saveReconciliationFinding(tx *gorm.DB, storageID, scanID uint64, finding model.StorageReconciliationFinding) error {
	return tx.Exec(`INSERT INTO storage_reconciliation_findings(storage_id,object_key,kind,asset_id,user_id,byte_size,detail,scan_id)
		VALUES(?,?,?,?,?,?,?,?) ON CONFLICT (storage_id,object_key,kind) DO UPDATE SET scan_id=EXCLUDED.scan_id,
		seen_at=clock_timestamp(),sightings=storage_reconciliation_findings.sightings+1,byte_size=EXCLUDED.byte_size,
		asset_id=EXCLUDED.asset_id,user_id=EXCLUDED.user_id,detail=EXCLUDED.detail,resolved_at=NULL,
		reviewed_at=NULL,reviewed_by=NULL,review_note=''`,
		storageID, finding.ObjectKey, finding.Kind, finding.AssetID, finding.UserID, finding.ByteSize, finding.Detail, scanID).Error
}

// ReconciliationFindings 按存储和用户分页读取对账异常。
func (r *StorageLifecycleRepository) ReconciliationFindings(ctx context.Context, filter model.StorageReconciliationFilter) ([]model.StorageReconciliationFinding, error) {
	findings := []model.StorageReconciliationFinding{}
	err := r.db.WithContext(ctx).Raw(`SELECT id,storage_id,object_key,kind,asset_id,user_id,byte_size,detail,seen_at,sightings,
		scan_id,resolved_at,reviewed_at,review_note FROM storage_reconciliation_findings WHERE
		(?=0 OR storage_id=?) AND (?=0 OR user_id=?) AND (?='' OR kind=?) AND (?=0 OR id<?) ORDER BY id DESC LIMIT 30`,
		filter.StorageID, filter.StorageID, filter.UserID, filter.UserID, filter.Kind, filter.Kind, filter.Before, filter.Before).Scan(&findings).Error
	return findings, err
}

// ReviewReconciliation 为当前的异常证据追加复查记录。
func (r *StorageLifecycleRepository) ReviewReconciliation(ctx context.Context, actor, findingID, scanID uint64, note string) error {
	return r.WithTx(ctx, func(tx *gorm.DB) error {
		result := tx.Exec(`UPDATE storage_reconciliation_findings SET reviewed_at=clock_timestamp(),reviewed_by=?,review_note=?
			WHERE id=? AND scan_id=? AND resolved_at IS NULL`, actor, note, findingID, scanID)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrStorageLifecycleConflict
		}
		if err := tx.Exec(`INSERT INTO storage_reconciliation_reviews(finding_id,scan_id,actor_id,note) VALUES (?,?,?,?)`,
			findingID, scanID, actor, note).Error; err != nil {
			return err
		}
		return lifecycleAudit(tx, 0, actor, "reconciliation_review", strconv.FormatUint(findingID, 10))
	})
}
