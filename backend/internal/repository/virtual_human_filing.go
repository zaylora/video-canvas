package repository

import (
	"context"
	"errors"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"video-canvas/internal/model"
)

// ErrFilingChanged 表示删除过程中真人的图片或备案状态已变化。
var ErrFilingChanged = errors.New("filing changed")

// DueFilings 返回到期的备案任务。
func (r *VirtualHumanRepository) DueFilings(ctx context.Context, now time.Time, limit int) ([]model.VirtualHumanImage, error) {
	var images []model.VirtualHumanImage
	const query = `WITH due AS (
		SELECT id, user_id, filing_next_at, CASE WHEN filing_phase <> ? THEN 1 WHEN filing_batch_id = 0 THEN 0 ELSE 2 END AS lane
		FROM virtual_human_image_filings WHERE filing_next_at <= ? AND (NOT filing_paused OR filing_phase <> ?)
	), ranked AS (
		SELECT *, row_number() OVER(PARTITION BY user_id, lane ORDER BY filing_next_at, id) AS turn FROM due
	) SELECT ` + filingImageColumns + ` FROM ranked JOIN virtual_human_image_filings f USING (id)
	JOIN virtual_human_images img ON img.id = f.image_id AND img.user_id = f.user_id
	ORDER BY ranked.turn, ranked.lane, ranked.filing_next_at, ranked.id LIMIT ?`
	err := r.db.WithContext(ctx).Raw(query, model.FilingQueued, now, model.FilingQueued, limit).Scan(&images).Error
	return images, err
}

// SaveFiling 仅在版本仍匹配时更新任务，重新提交时保留上次诊断。
func (r *VirtualHumanRepository) SaveFiling(ctx context.Context, img *model.VirtualHumanImage, restart bool) (bool, error) {
	if !restart && img.FilingBatchID == 0 && len(img.FilingProviderCalls) == 0 {
		return r.saveFiling(ctx, img, restart, img.AssetID)
	}
	var saved bool
	err := r.WithTx(ctx, func(tx *VirtualHumanRepository) error {
		before, eligible, err := tx.lockFilingForSave(ctx, img, restart)
		if err != nil || !eligible {
			return err
		}
		if restart {
			if err := tx.replaceImageAsset(img, before.AssetID); err != nil {
				return err
			}
		}
		saved, err = tx.saveFiling(ctx, img, restart, before.AssetID)
		if err != nil || !saved {
			return err
		}
		return tx.recordFilingUpdate(*before, img, restart)
	})
	img.FilingProviderCalls = nil
	return saved && err == nil, err
}

func (r *VirtualHumanRepository) lockFilingForSave(ctx context.Context, img *model.VirtualHumanImage, restart bool) (*model.VirtualHumanImage, bool, error) {
	if restart {
		var photo model.VirtualHumanImage
		if err := r.db.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ? AND user_id = ?", img.ID, img.UserID).Take(&photo).Error; err != nil {
			return nil, false, translate(err)
		}
	}
	var before model.VirtualHumanImage
	err := r.filingImages(ctx).Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "f"}}).
		Where("f.id = ? AND f.user_id = ? AND f.filing_revision = ?", img.FilingID, img.UserID, img.FilingRevision).Take(&before).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	if before.FilingPaused && before.FilingPhase == model.FilingQueued && !restart {
		return &before, false, nil
	}
	return &before, true, nil
}

func (r *VirtualHumanRepository) recordFilingUpdate(before model.VirtualHumanImage, img *model.VirtualHumanImage, restart bool) error {
	if err := r.recordFilingProviderCalls(img); err != nil {
		return err
	}
	if img.FilingBatchID == 0 {
		return nil
	}
	if restart && before.AssetID != img.AssetID {
		if err := r.updateFilingBatchAsset(img); err != nil {
			return err
		}
	}
	if filingEventChanged(before, img, restart) {
		return r.recordFilingBatchEvent(img)
	}
	return nil
}

func (r *VirtualHumanRepository) updateFilingBatchAsset(img *model.VirtualHumanImage) error {
	return r.db.Model(&model.FilingBatchItem{}).
		Where("user_id = ? AND batch_id = ? AND image_id = ?", img.UserID, img.FilingBatchID, img.ID).
		UpdateColumn("asset_id", img.AssetID).Error
}

func filingEventChanged(before model.VirtualHumanImage, image *model.VirtualHumanImage, restart bool) bool {
	return restart || before.FilingPhase != image.FilingPhase || before.FilingCode != image.FilingCode ||
		before.Error != image.Error || before.FilingAttempts != image.FilingAttempts ||
		(before.FilingNextAt == nil) != (image.FilingNextAt == nil)
}

func (r *VirtualHumanRepository) saveFiling(ctx context.Context, img *model.VirtualHumanImage, restart bool, previousAsset uint64) (bool, error) {
	fields := map[string]any{
		"channel_key": img.ChannelKey, "ark_asset_id": img.ArkAssetID, "status": img.Status, "error": img.Error,
		"filing_phase": img.FilingPhase, "filing_revision": img.FilingRevision + 1, "filing_next_at": img.FilingNextAt,
		"filing_started_at": img.FilingStartedAt, "filing_name": img.FilingName,
		"filing_base_url": img.FilingBaseURL, "filing_group_id": img.FilingGroupID, "filing_group_type": img.FilingGroupType,
		"filing_project": img.FilingProject, "filing_attempts": img.FilingAttempts, "filing_code": img.FilingCode,
		"filing_request_id": img.FilingRequestID, "filing_can_retry": img.FilingCanRetry,
	}
	if restart {
		fields["filing_finished_at"] = nil
		fields["filing_history"] = gorm.Expr(`filing_history || jsonb_build_array(jsonb_build_object(
			'name', filing_name, 'asset_id', ark_asset_id, 'channel', channel_key, 'base_url', filing_base_url,
			'group', filing_group_id, 'project', filing_project, 'code', filing_code, 'request_id', filing_request_id,
			'source_asset', ?::bigint))`, previousAsset)
	} else if img.Status == model.FilingActive || img.Status == model.FilingFailed {
		fields["filing_finished_at"] = gorm.Expr("coalesce(filing_finished_at, now())")
	}
	query := r.db.WithContext(ctx).Model(&model.VirtualHumanImageFiling{}).
		Where("id = ? AND user_id = ? AND filing_revision = ?", img.FilingID, img.UserID, img.FilingRevision)
	if img.FilingPhase == model.FilingSending {
		query = query.Where("NOT filing_paused")
	}
	res := query.Updates(fields)
	if restart && isUniqueViolation(res.Error) {
		return false, ErrDuplicate
	}
	if res.Error == nil && res.RowsAffected != 0 {
		img.FilingRevision++
	}
	return res.RowsAffected != 0, res.Error
}
