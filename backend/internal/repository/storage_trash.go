package repository

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"gorm.io/gorm"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/idcodec"
)

const cleanupLocation = `COALESCE((SELECT '个人资产库' || COALESCE(' / '||folder.name,'')
	FROM asset_library_items archive LEFT JOIN asset_folders folder ON folder.id=archive.folder_id AND folder.user_id=a.user_id
	WHERE archive.asset_id=a.id AND archive.user_id=a.user_id),CASE WHEN a.source='generated' THEN '生成历史' ELSE '上传素材' END)`

const trashAssetTitle = `COALESCE((SELECT NULLIF(btrim(archive.name),'') FROM asset_library_items archive WHERE archive.asset_id=a.id AND archive.user_id=a.user_id),
	NULLIF(btrim(a.file_name),''),'未命名素材')`

const trashProjectScope = ` FROM storage_cleanup_projects trash
	LEFT JOIN drama_projects drama ON trash.kind='drama' AND drama.id=trash.project_id AND drama.user_id=trash.user_id AND drama.deleted_at=trash.deleted_at
	LEFT JOIN canvas_projects canvas ON canvas.id=CASE WHEN trash.kind='canvas' THEN trash.project_id ELSE drama.canvas_project_id END
		AND canvas.user_id=trash.user_id
	WHERE trash.user_id=? AND trash.finalized_at IS NULL AND trash.deleted_at+interval '168 hours'>now()
	AND (drama.id IS NOT NULL OR trash.kind='canvas' AND canvas.deleted_at=trash.deleted_at AND canvas.drama_id IS NULL)`

const trashProjectRows = `SELECT trash.project_id AS resource_id,trash.kind,
	CASE WHEN trash.kind='canvas' THEN COALESCE(NULLIF(btrim(canvas.title),''),'未命名画布')
		ELSE COALESCE(NULLIF(btrim(drama.title),''),'未命名短剧') END AS title,
	CASE WHEN trash.kind='canvas' THEN '我的画布' ELSE '短剧工作室' END AS original_location,
	CASE WHEN trash.kind='canvas' AND jsonb_typeof(canvas.payload_json->'nodes')='array'
		AND NOT canvas.collaboration_active THEN jsonb_array_length(canvas.payload_json->'nodes')
		WHEN trash.kind='drama' THEN (SELECT count(*) FROM drama_episodes ep WHERE ep.drama_id=drama.id
			AND ep.user_id=drama.user_id AND ep.deleted_at=trash.deleted_at) END AS content_count,
	(SELECT cover.id FROM assets cover WHERE cover.id=canvas.cover_asset_id AND cover.user_id=trash.user_id
		AND cover.kind='image' AND NOT EXISTS (SELECT 1 FROM storage_lifecycle_items hidden WHERE hidden.asset_id=cover.id
			AND hidden.state IN ('deleting','deleted'))) AS preview_asset_id,
	EXISTS (SELECT 1 FROM assets cover WHERE cover.id=canvas.cover_asset_id AND cover.byte_size<=2097152) AS has_thumbnail,
	trash.deleted_at AS trashed_at,trash.deleted_at+interval '168 hours' AS recovery_until,
	0::bigint AS byte_size,'trashed' AS state,true AS can_restore,true AS can_purge,false AS can_retry,'' AS last_error` + trashProjectScope

const trashAssetRows = `SELECT a.id AS resource_id,CASE WHEN a.kind IN ('text','document') THEN 'text' ELSE a.kind END AS kind,
	` + trashAssetTitle + ` AS title,` + cleanupLocation + ` AS original_location,
	NULL::integer AS content_count,CASE WHEN i.state='trashed' AND ` + lifecyclePurgeDeadline + `>now() THEN a.id END AS preview_asset_id,
	(a.kind='image' AND a.byte_size<=2097152) AS has_thumbnail,
	i.updated_at AS trashed_at,` + lifecyclePurgeDeadline + ` AS recovery_until,a.byte_size,i.state,
	COALESCE(i.state='trashed' AND ` + lifecyclePurgeDeadline + `>now(),false) AS can_restore,
	(i.state='trashed' AND (` + cleanupReason + `)='candidate') AS can_purge,
	(i.self_service AND i.state='deleting' AND i.attempts<8 AND i.last_error IN ('storage_unavailable','delete_failed','deletion_unconfirmed','delete_start_unconfirmed')) AS can_retry,
	i.last_error` + assetScopeForCleanup + ` AND i.user_id=a.user_id AND i.state IN ('trashed','deleting')`

// StorageTrash 在一个查询快照内分页合并作品和素材。
func (r *StorageLifecycleRepository) StorageTrash(ctx context.Context, owner uint64, filter model.StorageTrashFilter) (model.StorageTrashPage, error) {
	page := model.StorageTrashPage{Items: []model.StorageTrashItem{}}
	var result []struct {
		model.StorageTrashItem
		Total          int
		Matched        int
		PurgeableCount int
	}
	err := r.db.WithContext(ctx).Raw(`WITH entries AS MATERIALIZED (`+trashProjectRows+` UNION ALL `+trashAssetRows+`),
		matched AS (SELECT * FROM entries WHERE (?=0 OR resource_id=? AND kind NOT IN ('canvas','drama'))
			AND strpos(lower(title||' '||original_location),lower(?))>0)
		SELECT paged.*, totals.* FROM (SELECT count(*) AS total,count(*) FILTER (WHERE can_purge) AS purgeable_count,
			(SELECT count(*) FROM matched) AS matched FROM entries) totals
		LEFT JOIN LATERAL (SELECT * FROM matched ORDER BY trashed_at DESC,kind,resource_id DESC LIMIT 30 OFFSET ?) paged ON true
		ORDER BY paged.trashed_at DESC,paged.kind,paged.resource_id DESC`,
		owner, owner, filter.AssetID, filter.AssetID, strings.TrimSpace(filter.Query), filter.Offset).Scan(&result).Error
	for _, row := range result {
		page.Total, page.Matched, page.PurgeableCount = row.Total, row.Matched, row.PurgeableCount
		if row.ResourceID != 0 {
			page.Items = append(page.Items, row.StorageTrashItem)
		}
	}
	return page, err
}

// StorageTrashReceipt 查询本人的已提交永久删除批次。
func (r *StorageLifecycleRepository) StorageTrashReceipt(ctx context.Context, owner uint64, id string) (model.StorageTrashReceipt, error) {
	var result model.StorageTrashReceipt
	err := r.db.WithContext(ctx).Raw(`SELECT jsonb_array_length(preview.snapshot)+jsonb_array_length(preview.projects) AS total,
		jsonb_array_length(preview.projects) AS project_count,
		count(*) FILTER (WHERE i.state='deleted' AND i.deleted_at>=preview.confirmed_at) AS released_count,
		count(*) FILTER (WHERE i.state='deleting' AND (i.next_attempt_at IS NOT NULL OR i.lease_until>clock_timestamp())) AS pending_count,
		COALESCE(sum(i.byte_size) FILTER (WHERE i.state='deleted' AND i.deleted_at>=preview.confirmed_at),0) AS released_bytes
		FROM storage_cleanup_previews preview LEFT JOIN LATERAL jsonb_array_elements(preview.snapshot) item ON true
		LEFT JOIN storage_lifecycle_items i ON i.asset_id=(item->>'asset_id')::bigint AND i.user_id=preview.user_id
		WHERE preview.id=? AND preview.user_id=? AND preview.action='purge' AND preview.confirmed_at IS NOT NULL GROUP BY preview.id`, id, owner).Scan(&result).Error
	if err == nil && result.Total == 0 {
		err = ErrNotFound
	}
	return result, err
}

// PrepareTrashPurge 按所有权冻结可删除的回收站作品和素材。
func (r *StorageLifecycleRepository) PrepareTrashPurge(ctx context.Context, owner uint64, ids []uint64, all bool, keys ...model.StorageTrashProjectKey) (preview model.StorageCleanupPreview, err error) {
	err = r.WithTx(ctx, func(tx *gorm.DB) error {
		if _, err := lockCleanup(tx); err != nil {
			return err
		}
		items, err := trashPurgeAssets(tx, owner, ids, all)
		if err != nil {
			return err
		}
		projects, err := trashPurgeProjects(tx, owner, all, keys)
		if err != nil {
			return err
		}
		if len(items)+len(projects) == 0 {
			return ErrStorageLifecycleConflict
		}
		if err := verifyTrashClearScope(tx, owner, all, len(items), len(projects)); err != nil {
			return err
		}
		preview, err = saveCleanupPreview(tx, owner, "purge", items)
		if err != nil {
			return err
		}
		preview.AllClearable = all
		for index, item := range items {
			if item.TrashTitle != "" {
				preview.Items[index].FileName = item.TrashTitle
			}
		}
		return saveTrashProjects(tx, &preview, projects)
	})
	return preview, err
}

func trashPurgeAssets(tx *gorm.DB, owner uint64, ids []uint64, all bool) ([]cleanupSnapshot, error) {
	if all {
		if err := tx.Raw(`SELECT a.id`+assetScopeForCleanup+` AND i.user_id=a.user_id AND i.state='trashed' AND (`+cleanupReason+`)='candidate'
			ORDER BY a.id`, owner).Scan(&ids).Error; err != nil {
			return nil, err
		}
	}
	if len(ids) == 0 {
		return nil, nil
	}
	items, err := cleanupSnapshots(tx, owner, "purge", ids)
	if err != nil {
		return nil, err
	}
	for _, item := range items {
		if item.State != "trashed" {
			return nil, ErrStorageLifecycleConflict
		}
	}
	return items, nil
}

func verifyTrashClearScope(tx *gorm.DB, owner uint64, all bool, assets, projects int) error {
	if !all {
		return nil
	}
	var clearable bool
	if err := tx.Raw(`SELECT ?=(SELECT count(*)`+assetScopeForCleanup+` AND i.user_id=a.user_id AND i.state IN ('trashed','deleting'))
		AND ?=(SELECT count(*)`+trashProjectScope+`)`, assets, owner, projects, owner).Scan(&clearable).Error; err != nil {
		return err
	}
	if !clearable {
		return ErrStorageLifecycleConflict
	}
	return nil
}

type trashProjectSnapshot struct {
	ProjectID uint64
	Kind      string
	TrashedAt time.Time
}

func trashPurgeProjects(tx *gorm.DB, owner uint64, all bool, keys []model.StorageTrashProjectKey) ([]model.StorageTrashItem, error) {
	query := tx.Table("(?) entries", tx.Raw(trashProjectRows, owner)).Order("trashed_at DESC, kind, resource_id DESC")
	if !all {
		if len(keys) == 0 {
			return nil, nil
		}
		pairs := make([][]any, 0, len(keys))
		for _, key := range keys {
			id, valid := idcodec.Decode(key.ID)
			if !valid || id == 0 {
				return nil, ErrStorageLifecycleConflict
			}
			pairs = append(pairs, []any{key.Kind, id})
		}
		query = query.Where("(kind, resource_id) IN ?", pairs)
	}
	var rows []model.StorageTrashItem
	if err := query.Scan(&rows).Error; err != nil {
		return nil, err
	}
	if !all && len(rows) != len(keys) {
		return nil, ErrStorageLifecycleConflict
	}
	return rows, nil
}

func saveTrashProjects(tx *gorm.DB, preview *model.StorageCleanupPreview, projects []model.StorageTrashItem) error {
	if len(projects) == 0 {
		return nil
	}
	preview.Projects = projects
	snapshot := make([]trashProjectSnapshot, 0, len(projects))
	for _, project := range projects {
		snapshot = append(snapshot, trashProjectSnapshot{project.ResourceID, project.Kind, project.TrashedAt})
	}
	encoded, err := json.Marshal(snapshot)
	if err != nil {
		return err
	}
	return tx.Exec(`UPDATE storage_cleanup_previews SET projects=?::jsonb WHERE id=?`, string(encoded), preview.ID).Error
}

func finalizeTrashProjects(tx *gorm.DB, owner uint64, projects []trashProjectSnapshot) error {
	for _, project := range projects {
		result := tx.Exec(`UPDATE storage_cleanup_projects SET finalized_at=clock_timestamp() WHERE user_id=? AND kind=? AND project_id=?
			AND deleted_at=? AND deleted_at+interval '168 hours'>clock_timestamp() AND finalized_at IS NULL`,
			owner, project.Kind, project.ProjectID, project.TrashedAt)
		if err := cleanupRestoreResult(result); err != nil {
			return err
		}
	}
	return nil
}
