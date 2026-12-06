package repository

import (
	"context"
	"errors"
	"fmt"
	"time"

	"gorm.io/gorm"

	"video-canvas/internal/model"
)

// ErrStorageLifecycleConflict 表示操作前置状态或策略不再有效。
var ErrStorageLifecycleConflict = errors.New("storage lifecycle state or policy changed")

// StorageLifecycleRepository 管理生命周期投影、状态与审计。
type StorageLifecycleRepository struct{ db *gorm.DB }

// NewStorageLifecycleRepository 创建素材生命周期仓储。
func NewStorageLifecycleRepository(db *gorm.DB) *StorageLifecycleRepository {
	return &StorageLifecycleRepository{db: db}
}

// WithTx 在同一事务内提交状态和审计。
func (r *StorageLifecycleRepository) WithTx(ctx context.Context, fn func(*gorm.DB) error) error {
	return r.db.WithContext(ctx).Transaction(fn)
}

func lifecyclePolicy(tx *gorm.DB, lock string) (model.StorageLifecyclePolicy, error) {
	var policy model.StorageLifecyclePolicy
	err := tx.Raw(`SELECT * FROM storage_lifecycle_policy WHERE id = true ` + lock).Scan(&policy).Error
	return policy, err
}

// Policy 读取当前试点规则。
func (r *StorageLifecycleRepository) Policy(ctx context.Context) (model.StorageLifecyclePolicy, error) {
	return lifecyclePolicy(r.db.WithContext(ctx), "")
}

// SetPolicy 使用修订号更新规则并记录操作者。
func (r *StorageLifecycleRepository) SetPolicy(ctx context.Context, actor uint64, policy model.StorageLifecyclePolicy) error {
	return r.WithTx(ctx, func(tx *gorm.DB) error {
		current, err := lifecyclePolicy(tx, "FOR UPDATE")
		if err != nil {
			return err
		}
		if current.Revision != policy.Revision {
			return ErrStorageLifecycleConflict
		}
		changed := current.RetentionDays != policy.RetentionDays || current.RecycleDays != policy.RecycleDays ||
			current.PilotUserID != policy.PilotUserID || current.IncludeExisting != policy.IncludeExisting
		if err := tx.Exec(`UPDATE storage_lifecycle_policy SET revision = revision + 1, mode = ?, retention_days = ?,
			recycle_days = ?, pilot_user_id = ?, include_existing = ?, starts_at = CASE WHEN ? THEN now() ELSE starts_at END WHERE id`,
			policy.Mode, policy.RetentionDays, policy.RecycleDays, policy.PilotUserID, policy.IncludeExisting, changed).Error; err != nil {
			return err
		}
		return lifecycleAudit(tx, 0, actor, "policy", fmt.Sprintf("%s→%s, revision=%d, pilot=%d, retention=%d, recycle=%d, existing=%t",
			current.Mode, policy.Mode, policy.Revision+1, policy.PilotUserID, policy.RetentionDays, policy.RecycleDays, policy.IncludeExisting))
	})
}

const lifecycleAssets = ` FROM assets AS a
	LEFT JOIN generation_tasks AS t ON t.id = a.task_id AND t.user_id = a.user_id
	LEFT JOIN storage_lifecycle_items AS i ON i.asset_id = a.id
	CROSS JOIN storage_lifecycle_policy AS p `

const lifecycleReference = `SELECT min(source) FROM storage_lifecycle_refs AS ref
	WHERE ref.ref IN ('id:' || a.id, 'key:' || a.storage_key)`

const lifecycleRetentionDeadline = `GREATEST(a.created_at, CASE WHEN i.state = 'restored' THEN i.updated_at END)
	+ p.retention_days * interval '24 hours'`

const lifecyclePurgeDeadline = `CASE WHEN i.state = 'trashed' AND i.purge_at IS NOT NULL AND NOT i.self_service
	THEN GREATEST(i.purge_at, i.updated_at + p.recycle_days * interval '24 hours') ELSE i.purge_at END`

const lifecycleReason = `CASE
	WHEN i.state = 'kept' THEN 'kept'
	WHEN i.state IN ('trashed','deleting') THEN i.state
	WHEN EXISTS (SELECT 1 FROM storage_cleanup_holds WHERE asset_id=a.id) THEN 'held'
	WHEN a.source <> 'generated' OR a.public_url <> '' THEN 'original'
	WHEN a.byte_size <= 0 OR a.storage_id <= 0 OR a.storage_key !~ '^g[0-9]+/[0-9]{6}/[a-zA-Z0-9_.-]+$' THEN 'unknown_location'
	WHEN t.id IS NULL THEN 'unknown_origin'
	WHEN t.status <> 'succeeded' THEN 'task_not_succeeded'
	WHEN NOT storage_lifecycle_ready() THEN 'projection_incomplete'
	WHEN EXISTS (SELECT 1 FROM storage_lifecycle_refs AS ref WHERE ref.ref IN ('id:' || a.id, 'key:' || a.storage_key)) THEN 'referenced'
	WHEN EXISTS (SELECT 1 FROM storage_lifecycle_refs AS ref WHERE ref.ref = 'unknown') THEN 'unknown_reference'
	WHEN t.canvas_project_id IS NOT NULL OR t.node_id <> '' OR a.generation_output_key !~ '^(url|inline):[0-9]+$' THEN 'project_or_non_temporary'
	WHEN p.pilot_user_id <> 0 AND p.pilot_user_id <> a.user_id THEN 'outside_pilot'
	WHEN NOT p.include_existing AND a.created_at < p.starts_at THEN 'existing'
	WHEN ` + lifecycleRetentionDeadline + ` > now() THEN 'retention'
	ELSE 'candidate' END`

// Preview 只读计算给定范围内的候选与保护原因。
func (r *StorageLifecycleRepository) Preview(ctx context.Context, before, userID, storageID uint64, reason string, limit int) ([]model.StorageLifecycleItem, error) {
	items := []model.StorageLifecycleItem{}
	err := r.db.WithContext(ctx).Raw(`SELECT * FROM (SELECT a.id AS asset_id, a.user_id, a.storage_id, a.byte_size,
		COALESCE(i.state,'active') AS state, i.notified_at, COALESCE(i.expires_at, `+lifecycleRetentionDeadline+`) AS expires_at,
		`+lifecyclePurgeDeadline+` AS purge_at, a.created_at, a.kind, a.created_at < p.starts_at AS existing, p.revision AS policy_revision,
		`+lifecycleReason+` AS reason, COALESCE((`+lifecycleReference+`),'') AS reference_source `+lifecycleAssets+`
		WHERE a.user_id > 0 AND (? = 0 OR a.id < ?) AND (? = 0 OR a.user_id = ?) AND (? = 0 OR a.storage_id = ?)) AS candidates
		WHERE (? = '' OR reason = ?) ORDER BY asset_id DESC LIMIT ?`, before, before, userID, userID, storageID, storageID, reason, reason, limit).Scan(&items).Error
	return items, err
}

// Items 按范围分页读取生命周期记录。
func (r *StorageLifecycleRepository) Items(ctx context.Context, userID, before uint64, state string, limit int) ([]model.StorageLifecycleItem, error) {
	items := []model.StorageLifecycleItem{}
	query := `SELECT i.asset_id, i.user_id, i.storage_id, i.storage_key, i.byte_size, i.state, i.policy_revision,
		i.notified_at, i.expires_at, ` + lifecyclePurgeDeadline + ` AS purge_at, i.next_attempt_at, i.lease_until,
		i.updated_at, i.deleted_at, i.attempts, i.last_error, i.lease_token, (` + lifecyclePersonalPurge + `) AS can_purge,
		i.kind, cfg.name AS storage_name, CASE WHEN i.last_error <> '' THEN i.next_attempt_at END AS retry_at
		FROM storage_lifecycle_items AS i
		LEFT JOIN assets AS a ON a.id = i.asset_id AND a.user_id = i.user_id
		LEFT JOIN storage_configs cfg ON cfg.id = i.storage_id
		CROSS JOIN storage_lifecycle_policy AS p
		WHERE (? = 0 OR i.user_id = ?) AND (? = 0 OR i.asset_id < ?)`
	args := []any{userID, userID, before, before}
	if state == "failed" {
		query += ` AND i.state = 'deleting' AND i.last_error <> ''`
	} else if state != "" {
		query += ` AND i.state = ?`
		args = append(args, state)
	}
	args = append(args, limit)
	err := r.db.WithContext(ctx).Raw(query+` ORDER BY i.asset_id DESC LIMIT ?`, args...).Scan(&items).Error
	return items, err
}

const lifecyclePersonalPurge = `i.state = 'trashed' AND i.purge_at IS NOT NULL
	AND p.mode IN ('manual','automatic') AND p.pilot_user_id = i.user_id
	AND a.storage_id = i.storage_id AND a.storage_key = i.storage_key AND a.byte_size = i.byte_size
	AND (a.created_at >= p.starts_at OR (p.include_existing AND EXISTS (
		SELECT 1 FROM storage_lifecycle_approvals WHERE asset_id = i.asset_id AND policy_starts_at = p.starts_at)))
	AND storage_lifecycle_ready() AND NOT EXISTS (
		SELECT 1 FROM storage_lifecycle_refs WHERE ref IN ('id:' || i.asset_id, 'key:' || i.storage_key, 'unknown'))`

// Events 返回指定素材的操作审计。
func (r *StorageLifecycleRepository) Events(ctx context.Context, assetID uint64) ([]model.StorageLifecycleAudit, error) {
	items := []model.StorageLifecycleAudit{}
	err := r.db.WithContext(ctx).Table("storage_lifecycle_events").Where("asset_id = ?", assetID).
		Order("id DESC").Limit(100).Find(&items).Error
	return items, err
}

func lifecycleAudit(tx *gorm.DB, assetID, actor uint64, action, detail string) error {
	return tx.Exec(`INSERT INTO storage_lifecycle_events (asset_id, actor_id, action, detail, created_at)
		VALUES (?,?,?,?,clock_timestamp())`, assetID, actor, action, detail).Error
}

func lifecycleAsset(tx *gorm.DB, userID, assetID uint64) (model.Asset, error) {
	var asset model.Asset
	err := tx.Raw(`SELECT * FROM assets WHERE id = ? AND (? = 0 OR user_id = ?) FOR UPDATE`, assetID, userID, userID).
		Scan(&asset).Error
	if err == nil && asset.ID == 0 {
		err = ErrNotFound
	}
	return asset, err
}

func lifecycleItem(tx *gorm.DB, id uint64) (model.StorageLifecycleItem, error) {
	var item model.StorageLifecycleItem
	err := tx.First(&item, "asset_id = ?", id).Error
	return item, translate(err)
}

func lifecycleRefCheck(tx *gorm.DB, asset model.Asset) (bool, error) {
	var exists bool
	err := tx.Raw(`SELECT NOT storage_lifecycle_ready() OR EXISTS (SELECT 1 FROM storage_cleanup_holds WHERE asset_id=?) OR
		EXISTS (SELECT 1 FROM storage_cleanup_effective_refs WHERE ref IN ('id:' || ?::bigint, 'key:' || ?::text, 'unknown'))`,
		asset.ID, asset.ID, asset.StorageKey).Scan(&exists).Error
	return exists, err
}

func lifecycleScheduled(tx *gorm.DB, state string, clause string) ([]uint64, error) {
	var ids []uint64
	err := tx.Raw(`SELECT i.asset_id FROM storage_lifecycle_items AS i
		JOIN assets AS a ON a.id = i.asset_id AND a.storage_id = i.storage_id AND a.storage_key = i.storage_key AND a.byte_size = i.byte_size
		CROSS JOIN storage_lifecycle_policy AS p
	WHERE i.state = ? AND NOT i.self_service AND p.mode <> 'observe' AND (p.pilot_user_id = 0 OR p.pilot_user_id = a.user_id)
		AND (a.created_at >= p.starts_at OR (p.include_existing AND EXISTS (
			SELECT 1 FROM storage_lifecycle_approvals WHERE asset_id = a.id AND policy_starts_at = p.starts_at)))
		AND `+clause+` ORDER BY i.updated_at, i.asset_id LIMIT 20`, state).
		Scan(&ids).Error
	return ids, err
}

func lifecycleDue(created time.Time, days int) time.Time {
	return created.Add(time.Duration(days) * 24 * time.Hour)
}
