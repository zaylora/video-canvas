package repository

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"video-canvas/internal/model"
)

const storageQuotaPreviewTTL = 15 * time.Minute

func currentStorageDraft(tx *gorm.DB, activeID, draftID uint64) (*model.StorageQuotaPolicy, error) {
	draft, err := optionalStoragePolicy(tx.Where("state = 'draft' AND id = ?", draftID))
	if err == nil && (draft == nil || draft.BaseID != activeID) {
		err = ErrRevisionConflict
	}
	return draft, err
}

// Preview 预估策略变动并生成限时确认凭证。
func (r *StorageQuotaRepository) Preview(ctx context.Context, actor, draftID uint64, effectiveAt *time.Time) (result model.StorageQuotaPreview, err error) {
	err = storagePolicyWrite(r.db.WithContext(ctx), func(tx *gorm.DB, active model.StorageQuotaPolicy, now time.Time) error {
		draft, err := currentStorageDraft(tx, active.ID, draftID)
		if err != nil {
			return err
		}
		if effectiveAt != nil && !effectiveAt.After(now) {
			return ErrStorageQuotaInvalid
		}
		asOf := now
		if effectiveAt != nil {
			asOf = *effectiveAt
		}
		if err := storagePolicyImpact(tx, active, *draft, asOf, &result); err != nil {
			return err
		}
		result.ID = uuid.NewString()
		result.EffectiveAt = effectiveAt
		result.ExpiresAt = now.Add(storageQuotaPreviewTTL)
		return tx.Model(draft).Updates(map[string]any{
			"preview_id": result.ID, "preview_actor_id": actor, "preview_at": now, "preview_effective_at": effectiveAt,
		}).Error
	})
	return result, err
}

func storagePolicyImpact(tx *gorm.DB, active, draft model.StorageQuotaPolicy, asOf time.Time, result *model.StorageQuotaPreview) error {
	activePlans, err := json.Marshal(active.Plans)
	if err != nil {
		return err
	}
	draftPlans, err := json.Marshal(draft.Plans)
	if err != nil {
		return err
	}
	return tx.Raw(`WITH usage AS (
		SELECT user_id, SUM(byte_size) AS bytes FROM assets
		WHERE public_url = '' AND source <> ? AND byte_size > 0 GROUP BY user_id
	), reserved AS (
		SELECT user_id, SUM(bytes) AS bytes FROM storage_quota_reservations GROUP BY user_id
	), limits AS (
		SELECT COALESCE(usage.bytes, 0) + COALESCE(reserved.bytes, 0) AS occupied,
		       COALESCE(reserved.bytes, 0) AS reserved,
		       COALESCE(e.override_bytes, ((?::jsonb)->e.plan_key->>'bytes')::numeric, ?::numeric) + expansion.bytes AS before_limit,
		       COALESCE(e.override_bytes, ((?::jsonb)->e.plan_key->>'bytes')::numeric, ?::numeric) + expansion.bytes AS after_limit
		FROM users u LEFT JOIN storage_quota_entitlements e ON e.user_id = u.id
		LEFT JOIN usage ON usage.user_id = u.id LEFT JOIN reserved ON reserved.user_id = u.id
		CROSS JOIN LATERAL (SELECT CASE WHEN e.grant_expires_at > ? THEN e.grant_bytes ELSE 0 END AS bytes) expansion
		WHERE u.deleted_at IS NULL
	), impact AS (
		SELECT occupied, reserved,
		       CASE WHEN before_limit > 9223372036854775807 THEN 9223372036854775807 ELSE before_limit END AS before_limit,
		       CASE WHEN after_limit > 9223372036854775807 THEN 9223372036854775807 ELSE after_limit END AS after_limit
		FROM limits
	)
	SELECT COUNT(*) FILTER (WHERE before_limit IS DISTINCT FROM after_limit) AS affected,
	       COUNT(*) FILTER (WHERE occupied > after_limit AND (before_limit IS NULL OR occupied <= before_limit)) AS newly_over_limit,
	       COUNT(*) FILTER (WHERE reserved > 0 AND before_limit IS DISTINCT FROM after_limit) AS with_in_flight
	FROM impact`, model.AssetSourceOfficial, string(activePlans), active.DefaultBytes, string(draftPlans), draft.DefaultBytes, asOf).Scan(result).Error
}

// Publish 核对预览凭证并发布草稿。
func (r *StorageQuotaRepository) Publish(ctx context.Context, actor, draftID uint64, previewID, reason string) (result model.StorageQuotaPolicy, err error) {
	if previewID == "" || !validStorageQuotaReason(reason) {
		return result, ErrStorageQuotaInvalid
	}
	err = storagePolicyWrite(r.db.WithContext(ctx), func(tx *gorm.DB, active model.StorageQuotaPolicy, now time.Time) error {
		draft, err := currentStorageDraft(tx, active.ID, draftID)
		if err != nil {
			return err
		}
		scheduled, err := pendingStoragePolicy(tx, now)
		if err != nil {
			return err
		}
		if scheduled != nil {
			return ErrRevisionConflict
		}
		when, err := confirmStoragePreview(tx, draftID, actor, previewID, now)
		if err != nil {
			return err
		}
		result = *draft
		result.State, result.ActorID, result.Reason, result.EffectiveAt = "published", actor, reason, &when
		if err := tx.Model(draft).Updates(map[string]any{"state": result.State, "actor_id": actor, "reason": reason, "effective_at": when}).Error; err != nil {
			return err
		}
		return recordStorageAudit(tx, actor, nil, "publish", reason, active, result)
	})
	return result, err
}

func confirmStoragePreview(tx *gorm.DB, draftID, actor uint64, previewID string, now time.Time) (time.Time, error) {
	var preview struct {
		PreviewAt          *time.Time
		PreviewEffectiveAt *time.Time
	}
	query := tx.Model(&model.StorageQuotaPolicy{}).Select("preview_at, preview_effective_at").
		Where("id = ? AND preview_id = ? AND preview_actor_id = ?", draftID, previewID, actor)
	if err := query.Scan(&preview).Error; err != nil {
		return now, err
	}
	if preview.PreviewAt == nil || !preview.PreviewAt.Add(storageQuotaPreviewTTL).After(now) {
		return now, ErrRevisionConflict
	}
	if preview.PreviewEffectiveAt == nil {
		return now, nil
	}
	if !preview.PreviewEffectiveAt.After(now) {
		return now, ErrRevisionConflict
	}
	return *preview.PreviewEffectiveAt, nil
}

// CancelPolicy 撤销尚未开始生效的策略。
func (r *StorageQuotaRepository) CancelPolicy(ctx context.Context, actor, policyID uint64, reason string) error {
	if !validStorageQuotaReason(reason) {
		return ErrStorageQuotaInvalid
	}
	return storagePolicyWrite(r.db.WithContext(ctx), func(tx *gorm.DB, _ model.StorageQuotaPolicy, now time.Time) error {
		pending, err := pendingStoragePolicy(tx, now)
		if err != nil {
			return err
		}
		if pending == nil || pending.ID != policyID {
			return ErrRevisionConflict
		}
		if err := tx.Model(pending).Update("state", "cancelled").Error; err != nil {
			return err
		}
		cancelled := *pending
		cancelled.State = "cancelled"
		return recordStorageAudit(tx, actor, nil, "cancel", reason, pending, cancelled)
	})
}
