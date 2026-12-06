package repository

import (
	"encoding/json"
	"errors"
	"time"

	"gorm.io/gorm"

	"video-canvas/internal/model"
)

const adminStorageAccess = `EXISTS (SELECT 1 FROM users actor WHERE actor.id = ? AND actor.deleted_at IS NULL
	AND actor.status = ? AND actor.role IN (?, ?))`

func withAdminStorageAccess(query *gorm.DB, actorID uint64) *gorm.DB {
	return query.Where(adminStorageAccess, actorID, model.UserStatusActive, model.RoleSuperAdmin, model.RoleAdmin)
}

func attachAdminStorageQuotas(db *gorm.DB, actorID uint64, ids []uint64, rows []model.AdminUserRow) error {
	if actorID == 0 || len(ids) == 0 {
		return nil
	}
	var entitlements []model.StorageQuotaEntitlement
	query := db.Table("users u").Where("u.id IN ?", ids).
		Joins("LEFT JOIN storage_quota_entitlements e ON e.user_id = u.id").
		Select("u.id AS user_id, e.plan_key, e.override_bytes, e.grant_bytes, e.grant_expires_at")
	if err := withAdminStorageAccess(query, actorID).Scan(&entitlements).Error; err != nil || len(entitlements) == 0 {
		return err
	}
	now, err := storageQuotaNow(db)
	if err != nil {
		return err
	}
	policy, err := activeStoragePolicy(db, now)
	if errors.Is(err, ErrNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	quotas := make(map[uint64]*model.AdminUserStorageQuota, len(entitlements))
	for _, entitlement := range entitlements {
		limit, _, _ := storageAllowance(policy, entitlement, now)
		quotas[entitlement.UserID] = &model.AdminUserStorageQuota{LimitBytes: limit, CheckedAt: now}
	}
	for index := range rows {
		rows[index].StorageQuota = quotas[rows[index].ID]
	}
	return nil
}

func adminStorageListQuery(db, base *gorm.DB, filter UserListFilter) (*gorm.DB, string, error) {
	order := "u.id DESC"
	if filter.Sort == "storage_used" || filter.StorageFilter == "over_limit" {
		base = base.Joins(`LEFT JOIN LATERAL (
			SELECT COALESCE(SUM(byte_size), 0) AS bytes FROM assets
			WHERE user_id = u.id AND byte_size > 0 AND public_url = '' AND source <> ?
		) storage_usage ON TRUE`, model.AssetSourceOfficial)
	}
	if filter.Sort == "storage_used" {
		order = "storage_usage.bytes DESC, u.id DESC"
	}
	if filter.StorageFilter == "" && filter.Sort != "grant_expiry" {
		return base, order, nil
	}
	now, err := storageQuotaNow(db)
	if err != nil {
		return nil, "", err
	}
	base = base.Joins("LEFT JOIN storage_quota_entitlements e ON e.user_id = u.id")
	base = withAdminStorageAccess(base, filter.ActorID)
	if filter.Sort == "grant_expiry" {
		base = base.Joins("LEFT JOIN LATERAL (SELECT e.grant_expires_at AS expires_at WHERE e.grant_expires_at > ?) storage_grant ON TRUE", now)
		order = "storage_grant.expires_at ASC NULLS LAST, u.id DESC"
	}
	switch filter.StorageFilter {
	case "grant_active":
		base = base.Where("e.grant_expires_at > ?", now)
	case "over_limit":
		base, err = filterStorageOverLimit(db, base, now)
	}
	return base, order, err
}

func filterStorageOverLimit(db, base *gorm.DB, now time.Time) (*gorm.DB, error) {
	policy, err := activeStoragePolicy(db, now)
	if err != nil {
		return nil, err
	}
	plans, err := json.Marshal(policy.Plans)
	if err != nil {
		return nil, err
	}
	return base.Joins(`LEFT JOIN LATERAL (
		SELECT COALESCE(SUM(bytes), 0) AS bytes FROM storage_quota_reservations WHERE user_id = u.id
	) storage_reserved ON TRUE`).
		Joins(`LEFT JOIN LATERAL (
			SELECT COALESCE(e.override_bytes, ((?::jsonb)->e.plan_key->>'bytes')::numeric, ?::numeric)
			+ CASE WHEN e.grant_expires_at > ? THEN e.grant_bytes ELSE 0 END AS bytes
		) storage_limit ON TRUE`, string(plans), policy.DefaultBytes, now).
		Where(`storage_limit.bytes IS NOT NULL AND storage_usage.bytes + storage_reserved.bytes
			> LEAST(storage_limit.bytes, 9223372036854775807)`), nil
}
