package repository

import (
	"context"
	"time"

	"gorm.io/gorm"

	"video-canvas/internal/model"
)

const cleanupProjectList = `SELECT project_id,kind,title,deleted_at,deleted_at+interval '168 hours' AS recovery_until
	FROM storage_cleanup_projects WHERE user_id=? AND finalized_at IS NULL`

const cleanupProjectRefs = `SELECT refs.* FROM storage_lifecycle_refs refs
	CROSS JOIN LATERAL storage_cleanup_ref_project(refs.source,refs.source_key) project
	WHERE project.kind=? AND project.project_id=?`

// CleanupProjects 查询本人恢复期限内的项目。
func (r *StorageLifecycleRepository) CleanupProjects(ctx context.Context, owner uint64, offset int) ([]model.StorageCleanupProject, error) {
	projects := []model.StorageCleanupProject{}
	err := r.db.WithContext(ctx).Raw(cleanupProjectList+` AND deleted_at+interval '168 hours'>now()
		ORDER BY deleted_at DESC,kind,project_id LIMIT 30 OFFSET ?`, owner, offset).Scan(&projects).Error
	return projects, err
}

func findCleanupProject(db *gorm.DB, owner, id uint64, kind string) (model.StorageCleanupProject, error) {
	var project model.StorageCleanupProject
	table := "canvas_projects"
	condition := " AND drama_id IS NULL"
	if kind == "drama" {
		table = "drama_projects"
		condition = ""
	}
	err := db.Raw(`SELECT id AS project_id,? AS kind,title,deleted_at FROM `+table+`
		WHERE id=? AND user_id=? AND deleted_at IS NULL`+condition+`
		UNION ALL `+`SELECT project_id,kind,title,deleted_at FROM storage_cleanup_projects WHERE kind=? AND project_id=? AND user_id=? AND finalized_at IS NULL`,
		kind, id, owner, kind, id, owner).Scan(&project).Error
	if err == nil && project.ProjectID == 0 {
		err = ErrNotFound
	}
	if project.DeletedAt != nil {
		deadline := project.DeletedAt.Add(7 * 24 * time.Hour)
		project.RecoveryUntil = &deadline
	}
	return project, err
}

// CleanupProject 统计本人项目独占和共享的素材。
func (r *StorageLifecycleRepository) CleanupProject(ctx context.Context, owner, id uint64, kind string) (model.StorageCleanupProject, error) {
	db := r.db.WithContext(ctx)
	project, err := findCleanupProject(db, owner, id, kind)
	if err != nil {
		return project, err
	}
	var impact struct {
		RecoverableCount      int64
		SharedCount           int64
		EstimatedCleanupBytes int64
		Unknown               bool
	}
	err = db.Raw(`WITH project_refs AS MATERIALIZED (`+cleanupProjectRefs+`), linked AS (
		SELECT a.byte_size, a.public_url='' AND a.source IN ('upload','generated')
			AND a.storage_id>0 AND a.storage_key<>'' AND a.byte_size>0
			AND NOT EXISTS (SELECT 1 FROM storage_cleanup_holds WHERE asset_id=a.id)
			AND NOT EXISTS (SELECT 1 FROM storage_lifecycle_items WHERE asset_id=a.id AND state IN ('trashed','deleting','deleted')) AS eligible,
			EXISTS (SELECT 1 FROM storage_cleanup_effective_refs other
			WHERE other.ref IN ('id:'||a.id,'key:'||a.storage_key)
			AND NOT (other.source='asset_library_items' AND other.owner_id=a.user_id)
			AND NOT EXISTS (SELECT 1 FROM project_refs ours WHERE ours.source=other.source AND ours.source_key=other.source_key AND ours.ref=other.ref)) AS shared
		FROM assets a WHERE a.user_id=? AND EXISTS (SELECT 1 FROM project_refs WHERE ref IN ('id:'||a.id,'key:'||a.storage_key))
	) SELECT count(*) FILTER (WHERE NOT shared) AS recoverable_count,
		count(*) FILTER (WHERE shared) AS shared_count,
		CASE WHEN storage_lifecycle_ready() AND NOT EXISTS (SELECT 1 FROM storage_cleanup_effective_refs WHERE ref='unknown')
			THEN COALESCE(sum(byte_size) FILTER (WHERE NOT shared AND eligible),0) ELSE 0 END AS estimated_cleanup_bytes,
		NOT storage_lifecycle_ready() OR EXISTS (SELECT 1 FROM storage_cleanup_effective_refs WHERE ref='unknown') AS unknown FROM linked`,
		kind, id, owner).Scan(&impact).Error
	project.RecoverableCount, project.SharedCount, project.Unknown = impact.RecoverableCount, impact.SharedCount, impact.Unknown
	project.EstimatedCleanupBytes = impact.EstimatedCleanupBytes
	return project, err
}

// RestoreCleanupProject 在统一引用锁内恢复项目和子记录。
func (r *StorageLifecycleRepository) RestoreCleanupProject(ctx context.Context, owner, id uint64, kind string) error {
	return r.WithTx(ctx, func(tx *gorm.DB) error {
		if err := lockLifecycleReferences(tx); err != nil {
			return err
		}
		project, err := findCleanupProject(tx, owner, id, kind)
		if err != nil || project.DeletedAt == nil {
			return err
		}
		var blocked bool
		err = tx.Raw(`SELECT ?::timestamptz <= clock_timestamp() OR NOT storage_lifecycle_ready() OR EXISTS (
			SELECT 1 FROM (`+cleanupProjectRefs+`) refs JOIN storage_lifecycle_items i
			ON refs.ref IN ('id:'||i.asset_id,'key:'||i.storage_key) WHERE i.state IN ('trashed','deleting','deleted'))`,
			project.RecoveryUntil, kind, id).Scan(&blocked).Error
		if err != nil {
			return err
		}
		if blocked {
			return ErrStorageLifecycleConflict
		}
		return restoreCleanupProject(tx, owner, id, kind, *project.DeletedAt)
	})
}

func restoreCleanupProject(tx *gorm.DB, owner, id uint64, kind string, deletedAt time.Time) error {
	if kind == "drama" {
		result := tx.Unscoped().Model(&model.DramaProject{}).Where("user_id=? AND id=? AND deleted_at=?", owner, id, deletedAt).
			UpdateColumn("deleted_at", nil)
		if result.Error != nil || result.RowsAffected == 0 {
			return cleanupRestoreResult(result)
		}
		return setDramaChildDeletion(tx, owner, id, &deletedAt, nil)
	}
	return cleanupRestoreResult(tx.Unscoped().Model(&model.CanvasProject{}).Where("user_id=? AND id=? AND deleted_at=? AND drama_id IS NULL", owner, id, deletedAt).
		UpdateColumn("deleted_at", nil))
}

func cleanupRestoreResult(result *gorm.DB) error {
	if result.Error == nil && result.RowsAffected == 0 {
		return ErrStorageLifecycleConflict
	}
	return result.Error
}

func setDramaChildDeletion(tx *gorm.DB, owner, id uint64, previous, next *time.Time) error {
	for _, child := range []any{&model.CanvasProject{}, &model.DramaEpisode{}} {
		query := tx.Unscoped().Model(child).Where("user_id=? AND drama_id=?", owner, id)
		if previous == nil {
			query = query.Where("deleted_at IS NULL")
		} else {
			query = query.Where("deleted_at=?", *previous)
		}
		if err := query.UpdateColumn("deleted_at", next).Error; err != nil {
			return err
		}
	}
	return nil
}

func suppressProjectRecovery(tx *gorm.DB) error {
	return tx.Exec(`SELECT set_config('videocanvas.retiring_project','true',true)`).Error
}
