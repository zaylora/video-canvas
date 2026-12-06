package model

import "time"

// StorageCleanupFilter 限定管理空间列表的范围与分页。
type StorageCleanupFilter struct {
	View        string `form:"view" binding:"omitempty,oneof=candidate all trash record notified"`
	Kind        string `form:"kind" binding:"omitempty,oneof=image video audio text other"`
	Source      string `form:"source" binding:"omitempty,oneof=upload generated"`
	Query       string `form:"q" binding:"omitempty,max=120"`
	AssetID     uint64 `form:"asset_id"`
	ProjectKind string `form:"project_kind" binding:"omitempty,oneof=canvas drama"`
	ProjectID   string `form:"project_id" binding:"omitempty,len=32"`
	Sort        string `form:"sort" binding:"omitempty,oneof=size newest"`
	Offset      int    `form:"offset" binding:"min=0,max=100000"`
}

// StorageCleanupItem 展示素材的占用和当前清理状态。
type StorageCleanupItem struct {
	AssetID          uint64     `json:"asset_id,string"`
	FileName         string     `json:"file_name"`
	Kind             string     `json:"kind"`
	Source           string     `json:"source"`
	ByteSize         int64      `json:"byte_size,string"`
	State            string     `json:"state"`
	Reason           string     `json:"reason"`
	CreatedAt        time.Time  `json:"created_at"`
	PurgeAt          *time.Time `json:"purge_at"`
	DeletedAt        *time.Time `json:"deleted_at"`
	LastError        string     `json:"last_error,omitempty"`
	NextAttemptAt    *time.Time `json:"next_attempt_at,omitempty"`
	WeakCount        int        `json:"weak_count"`
	CanPurge         bool       `json:"can_purge"`
	CanRetry         bool       `json:"can_retry"`
	RecoveryUntil    *time.Time `json:"recovery_until,omitempty"`
	HoldReason       string     `json:"hold_reason,omitempty"`
	ThumbnailKey     string     `json:"thumbnail_key,omitempty"`
	OriginalLocation string     `json:"original_location,omitempty"`
}

// StorageCleanupProject 展示删除项目的影响与恢复时限。
type StorageCleanupProject struct {
	ProjectID             uint64     `json:"-"`
	ID                    string     `json:"id" gorm:"-"`
	Kind                  string     `json:"kind"`
	Title                 string     `json:"title"`
	DeletedAt             *time.Time `json:"deleted_at"`
	RecoveryUntil         *time.Time `json:"recovery_until"`
	RecoverableCount      int64      `json:"recoverable_count"`
	SharedCount           int64      `json:"shared_count"`
	EstimatedCleanupBytes int64      `json:"estimated_cleanup_bytes,string"`
	Unknown               bool       `json:"unknown"`
}

// StorageCleanupPreview 固定提交前核对的清理对象。
type StorageCleanupPreview struct {
	ID           string               `json:"id"`
	Items        []StorageCleanupItem `json:"items" gorm:"-"`
	Projects     []StorageTrashItem   `json:"projects,omitempty" gorm:"-"`
	ExpiresAt    time.Time            `json:"expires_at"`
	AllClearable bool                 `json:"all_clearable" gorm:"-"`
}

// StorageTrashFilter 分页搜索回收站。
type StorageTrashFilter struct {
	Query   string `form:"q" binding:"max=120"`
	Offset  int    `form:"offset" binding:"min=0,max=100000"`
	AssetID uint64 `form:"asset_id"`
}

// StorageTrashProjectKey identifies a work in a mixed purge request.
type StorageTrashProjectKey struct {
	Kind string `json:"kind" binding:"required,oneof=canvas drama"`
	ID   string `json:"id" binding:"required,len=32"`
}

// StorageTrashItem 是作品和素材在回收站中的统一视图。
type StorageTrashItem struct {
	ResourceID       uint64     `json:"-"`
	ID               string     `json:"id" gorm:"-"`
	Kind             string     `json:"kind"`
	Title            string     `json:"title"`
	OriginalLocation string     `json:"original_location"`
	ContentCount     *int       `json:"content_count,omitempty"`
	PreviewAssetID   uint64     `json:"preview_asset_id,string,omitempty"`
	HasThumbnail     bool       `json:"has_thumbnail"`
	TrashedAt        time.Time  `json:"trashed_at"`
	RecoveryUntil    *time.Time `json:"recovery_until"`
	ByteSize         int64      `json:"byte_size,string"`
	State            string     `json:"state"`
	CanRestore       bool       `json:"can_restore"`
	CanPurge         bool       `json:"can_purge"`
	CanRetry         bool       `json:"can_retry"`
	LastError        string     `json:"last_error,omitempty"`
}

// StorageTrashPage 汇总清理范围并返回统一分页。
type StorageTrashPage struct {
	Items          []StorageTrashItem `json:"items"`
	Total          int                `json:"total"`
	Matched        int                `json:"matched"`
	PurgeableCount int                `json:"purgeable_count"`
}

// StorageTrashReceipt 汇总一个已确认批次的实际结果。
type StorageTrashReceipt struct {
	Total         int   `json:"total"`
	ProjectCount  int   `json:"project_count"`
	PendingCount  int   `json:"pending_count"`
	ReleasedCount int   `json:"released_count"`
	ReleasedBytes int64 `json:"released_bytes,string"`
}

// StorageCleanupSummary 汇总当前可清理的登记容量。
type StorageCleanupSummary struct {
	CandidateCount int64 `json:"candidate_count"`
	CandidateBytes int64 `json:"candidate_bytes,string"`
}

// CleanupDeletionFilter 按用户、存储与素材定位原删除任务。
type CleanupDeletionFilter struct {
	UserID    uint64 `form:"user_id"`
	StorageID uint64 `form:"storage_id"`
	AssetID   uint64 `form:"asset_id"`
	Before    uint64 `form:"before"`
}

// CleanupDeletionInspection 汇集任务事件和对象版本证据。
type CleanupDeletionInspection struct {
	Task          StorageLifecycleItem    `json:"task"`
	Events        []StorageLifecycleAudit `json:"events"`
	VersionStatus string                  `json:"version_status"`
	Versions      *int                    `json:"versions,omitempty"`
	DeleteMarkers *int                    `json:"delete_markers,omitempty"`
}
