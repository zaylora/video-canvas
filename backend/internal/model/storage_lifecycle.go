package model

import (
	"time"

	"gorm.io/datatypes"
)

// StorageLifecyclePolicy 保存同一套跨实例生效的试点规则。
type StorageLifecyclePolicy struct {
	ID              bool      `json:"-" gorm:"primaryKey;default:true;check:storage_lifecycle_policy_id_check,id"`
	Revision        int64     `json:"revision" gorm:"not null;default:1"`
	Mode            string    `json:"mode" binding:"oneof=observe recycle manual automatic" gorm:"not null;default:observe;check:storage_lifecycle_policy_mode_check,mode IN ('observe','recycle','manual','automatic')"`
	RetentionDays   int       `json:"retention_days" binding:"min=2,max=3650" gorm:"type:integer;not null;default:14;check:storage_lifecycle_policy_retention_days_check,retention_days >= 2"`
	RecycleDays     int       `json:"recycle_days" binding:"min=1,max=365" gorm:"type:integer;not null;default:7;check:storage_lifecycle_policy_recycle_days_check,recycle_days >= 1"`
	PilotUserID     uint64    `json:"pilot_user_id,string" gorm:"not null;default:0"`
	StartsAt        time.Time `json:"starts_at" gorm:"not null;default:now()"`
	IncludeExisting bool      `json:"include_existing" gorm:"not null;default:false"`
}

// TableName 返回试点策略表名。
func (StorageLifecyclePolicy) TableName() string { return "storage_lifecycle_policy" }

// StorageLifecycleItem 保存素材生命周期、对象定位和结算结果。
type StorageLifecycleItem struct {
	AssetID         uint64     `json:"asset_id,string" gorm:"primaryKey;autoIncrement:false;index:storage_lifecycle_items_owner,priority:3,sort:desc"`
	UserID          uint64     `json:"user_id,string" gorm:"not null;index:storage_lifecycle_items_owner,priority:1"`
	StorageID       uint64     `json:"storage_id,string" gorm:"not null"`
	StorageKey      string     `json:"-" gorm:"not null;index:storage_lifecycle_items_key,where:state = 'deleting' OR state = 'deleted'"`
	ByteSize        int64      `json:"byte_size,string" gorm:"not null"`
	State           string     `json:"state" gorm:"not null;index:storage_lifecycle_items_due,priority:1;index:storage_lifecycle_items_owner,priority:2;check:storage_lifecycle_items_state_check,state IN ('notified','kept','restored','trashed','deleting','deleted')"`
	PolicyRevision  int64      `json:"policy_revision" gorm:"not null"`
	NotifiedAt      *time.Time `json:"notified_at"`
	ExpiresAt       *time.Time `json:"expires_at" gorm:"index:storage_lifecycle_items_due,priority:3"`
	PurgeAt         *time.Time `json:"purge_at" gorm:"index:storage_lifecycle_items_due,priority:4"`
	NextAttemptAt   *time.Time `json:"-" gorm:"index:storage_lifecycle_items_due,priority:2"`
	LeaseUntil      *time.Time `json:"-"`
	UpdatedAt       time.Time  `json:"updated_at" gorm:"not null;default:now()"`
	DeletedAt       *time.Time `json:"deleted_at"`
	Attempts        int        `json:"attempts" gorm:"type:integer;not null;default:0"`
	LastError       string     `json:"last_error,omitempty" gorm:"not null;default:''"`
	LeaseToken      string     `json:"-"`
	Reason          string     `json:"reason,omitempty" gorm:"-:migration"`
	ReferenceSource string     `json:"reference_source,omitempty" gorm:"-:migration"`
	Existing        bool       `json:"existing" gorm:"-:migration"`
	CreatedAt       time.Time  `json:"created_at" gorm:"-:migration"`
	Kind            string     `json:"kind" gorm:"type:text;not null;default:''"`
	CanPurge        bool       `json:"can_purge,omitempty" gorm:"->;-:migration"`
	DeleteStarted   bool       `json:"-" gorm:"->;-:migration"`
	SelfService     bool       `json:"self_service" gorm:"not null;default:false"`
	FileName        string     `json:"file_name,omitempty" gorm:"type:text;not null;default:''"`
	Source          string     `json:"source,omitempty" gorm:"type:text;not null;default:''"`
	SHA256          string     `json:"-" gorm:"column:sha256;type:text;not null;default:''"`
	WeakCount       int        `json:"weak_count,omitempty" gorm:"-:migration"`
	StorageName     string     `json:"storage_name,omitempty" gorm:"->;-:migration"`
	RetryAt         *time.Time `json:"retry_at,omitempty" gorm:"->;-:migration"`
}

// TableName 返回生命周期表名。
func (StorageLifecycleItem) TableName() string { return "storage_lifecycle_items" }

// StorageLifecycleAudit 展示一次已提交的生命周期操作。
type StorageLifecycleAudit struct {
	ID        uint64    `json:"-" gorm:"primaryKey;index:storage_lifecycle_events_asset,priority:2,sort:desc"`
	AssetID   uint64    `json:"-" gorm:"not null;index:storage_lifecycle_events_asset,priority:1"`
	ActorID   uint64    `json:"actor_id,string" gorm:"not null"`
	Action    string    `json:"action" gorm:"not null"`
	Detail    string    `json:"detail" gorm:"not null"`
	CreatedAt time.Time `json:"created_at" gorm:"not null"`
}

// TableName 返回回收审计表名。
func (StorageLifecycleAudit) TableName() string { return "storage_lifecycle_events" }

// StorageLifecycleBatch 固定一批经人工复核的素材和策略版本。
type StorageLifecycleBatch struct {
	ID             string                 `json:"id" gorm:"primaryKey"`
	Kind           string                 `json:"kind" gorm:"not null;check:storage_lifecycle_batches_kind_check,kind IN ('existing','delete','retry')"`
	ActorID        uint64                 `json:"-" gorm:"not null"`
	PolicyRevision int64                  `json:"policy_revision" gorm:"not null"`
	CreatedAt      time.Time              `json:"created_at" gorm:"not null;default:now();index:storage_lifecycle_batches_created,sort:desc"`
	ExpiresAt      time.Time              `json:"expires_at" gorm:"not null;default:(now() + interval '30 minutes')"`
	ConfirmedAt    *time.Time             `json:"confirmed_at"`
	Applied        int                    `json:"applied" gorm:"type:integer;not null;default:0"`
	Snapshot       datatypes.JSON         `json:"-" gorm:"type:jsonb;not null"`
	Items          []StorageLifecycleItem `json:"items" gorm:"-"`
}

// TableName 返回预演批次表名。
func (StorageLifecycleBatch) TableName() string { return "storage_lifecycle_batches" }

// StorageLifecycleApproval 绑定一次存量批准与对应的策略起点。
type StorageLifecycleApproval struct {
	AssetID        uint64                 `gorm:"primaryKey;autoIncrement:false"`
	BatchID        string                 `gorm:"not null"`
	Batch          *StorageLifecycleBatch `gorm:"foreignKey:BatchID"`
	PolicyStartsAt time.Time              `gorm:"not null"`
}

// StorageLifecycleRef 是一个来源记录里的结构化引用标记。
type StorageLifecycleRef struct {
	Source    string `gorm:"primaryKey;index:storage_lifecycle_refs_lookup,priority:3"`
	SourceKey string `gorm:"primaryKey"`
	Ref       string `gorm:"primaryKey;index:storage_lifecycle_refs_lookup,priority:1"`
	OwnerID   uint64 `gorm:"not null;default:0;index:storage_lifecycle_refs_lookup,priority:2"`
}

// StorageLifecycleStats 区分仍计费的回收队列和已确认释放的登记容量。
type StorageLifecycleStats struct {
	PendingBytes  int64      `json:"pending_bytes,string"`
	PendingCount  int64      `json:"pending_count"`
	FailedCount   int64      `json:"failed_count"`
	ReleasedBytes int64      `json:"released_bytes,string"`
	OldestPending *time.Time `json:"oldest_pending"`
}
