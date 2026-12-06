package model

import (
	"time"

	"gorm.io/datatypes"
)

// StorageCleanupPreviewRecord 持久保存待确认和已确认的素材快照。
type StorageCleanupPreviewRecord struct {
	ID          string         `gorm:"type:text;primaryKey"`
	UserID      uint64         `gorm:"not null"`
	Action      string         `gorm:"type:text;not null;check:storage_cleanup_previews_action_check,action IN ('trash','purge')"`
	Snapshot    datatypes.JSON `gorm:"type:jsonb;not null"`
	Projects    datatypes.JSON `gorm:"type:jsonb;not null;default:'[]'"`
	ExpiresAt   time.Time      `gorm:"not null;default:(now() + interval '10 minutes');index:storage_cleanup_previews_expires"`
	ConfirmedAt *time.Time
}

// TableName 返回预览表名。
func (StorageCleanupPreviewRecord) TableName() string { return "storage_cleanup_previews" }

// StorageCleanupHold 记录管理员的素材保护。
type StorageCleanupHold struct {
	AssetID   uint64    `gorm:"primaryKey;autoIncrement:false"`
	Reason    string    `gorm:"type:text;not null"`
	ActorID   uint64    `gorm:"not null"`
	CreatedAt time.Time `gorm:"not null;default:now()"`
}

// TableName 返回保护表名。
func (StorageCleanupHold) TableName() string { return "storage_cleanup_holds" }

// StorageCleanupProjectRecord 记录可恢复项目及原始删除时间。
type StorageCleanupProjectRecord struct {
	Kind        string    `gorm:"type:text;primaryKey;check:storage_cleanup_projects_kind_check,kind IN ('canvas','drama')"`
	ProjectID   uint64    `gorm:"primaryKey;autoIncrement:false"`
	UserID      uint64    `gorm:"not null;index:storage_cleanup_projects_owner,priority:1"`
	Title       string    `gorm:"type:text;not null"`
	DeletedAt   time.Time `gorm:"not null;index:storage_cleanup_projects_owner,priority:2,sort:desc"`
	FinalizedAt *time.Time
}

// TableName 返回项目恢复表名。
func (StorageCleanupProjectRecord) TableName() string { return "storage_cleanup_projects" }

// StorageReconciliationScanRecord 记录一页云端对账的范围和统计。
type StorageReconciliationScanRecord struct {
	ID            uint64    `gorm:"type:bigint GENERATED ALWAYS AS IDENTITY;primaryKey;autoIncrement:false"`
	StorageID     uint64    `gorm:"not null"`
	ConfigVersion int       `gorm:"type:integer;not null"`
	ActorID       uint64    `gorm:"not null"`
	Direction     string    `gorm:"type:text;not null;check:storage_reconciliation_scans_direction_check,direction IN ('remote','registered')"`
	ScanCursor    string    `gorm:"type:text;not null"`
	NextCursor    string    `gorm:"type:text;not null"`
	Checked       int       `gorm:"type:integer;not null"`
	VersionStatus string    `gorm:"type:text;not null"`
	CreatedAt     time.Time `gorm:"not null;default:clock_timestamp()"`
}

// TableName 返回对账扫描表名。
func (StorageReconciliationScanRecord) TableName() string { return "storage_reconciliation_scans" }

// StorageReconciliationFindingRecord 保存异常的最新证据及审查状态。
type StorageReconciliationFindingRecord struct {
	ID          uint64                           `gorm:"type:bigint GENERATED ALWAYS AS IDENTITY;primaryKey;autoIncrement:false;index:storage_reconciliation_findings_storage,priority:2,sort:desc;index:storage_reconciliation_findings_user,priority:2,sort:desc,where:user_id > 0"`
	StorageID   uint64                           `gorm:"not null;index:storage_reconciliation_findings_storage,priority:1;uniqueIndex:storage_reconciliation_findings_storage_id_object_key_kind_key,priority:1"`
	ObjectKey   string                           `gorm:"type:text;not null;uniqueIndex:storage_reconciliation_findings_storage_id_object_key_kind_key,priority:2"`
	Kind        string                           `gorm:"type:text;not null;uniqueIndex:storage_reconciliation_findings_storage_id_object_key_kind_key,priority:3;check:storage_reconciliation_findings_kind_check,kind IN ('orphan','missing','size_mismatch','versioning','visibility_unknown')"`
	AssetID     uint64                           `gorm:"not null;default:0"`
	UserID      uint64                           `gorm:"not null;default:0;index:storage_reconciliation_findings_user,priority:1,where:user_id > 0"`
	ByteSize    int64                            `gorm:"not null;default:0"`
	Detail      string                           `gorm:"type:text;not null;default:''"`
	FirstSeenAt time.Time                        `gorm:"not null;default:clock_timestamp()"`
	SeenAt      time.Time                        `gorm:"not null;default:clock_timestamp()"`
	Sightings   int                              `gorm:"type:integer;not null;default:1"`
	ScanID      uint64                           `gorm:"not null"`
	Scan        *StorageReconciliationScanRecord `gorm:"foreignKey:ScanID"`
	ResolvedAt  *time.Time
	ReviewedAt  *time.Time
	ReviewedBy  *uint64
	ReviewNote  string `gorm:"type:text;not null;default:''"`
}

// TableName 返回异常表名。
func (StorageReconciliationFindingRecord) TableName() string {
	return "storage_reconciliation_findings"
}

// StorageReconciliationReviewRecord 留存每一次复查结论。
type StorageReconciliationReviewRecord struct {
	ID        uint64                              `gorm:"type:bigint GENERATED ALWAYS AS IDENTITY;primaryKey;autoIncrement:false"`
	FindingID uint64                              `gorm:"not null"`
	Finding   *StorageReconciliationFindingRecord `gorm:"foreignKey:FindingID"`
	ScanID    uint64                              `gorm:"not null"`
	Scan      *StorageReconciliationScanRecord    `gorm:"foreignKey:ScanID"`
	ActorID   uint64                              `gorm:"not null"`
	Note      string                              `gorm:"type:text;not null"`
	CreatedAt time.Time                           `gorm:"not null;default:clock_timestamp()"`
}

// TableName 返回复查记录表名。
func (StorageReconciliationReviewRecord) TableName() string { return "storage_reconciliation_reviews" }
