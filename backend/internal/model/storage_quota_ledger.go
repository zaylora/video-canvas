package model

import "time"

// StorageQuotaOperation 储存一次稳定业务键的预留请求及终态。
type StorageQuotaOperation struct {
	Key        string           `gorm:"primaryKey"`
	State      string           `gorm:"not null;check:storage_quota_operations_state_check,state IN ('reserved','settled','released')"`
	Request    map[uint64]int64 `gorm:"type:jsonb;serializer:json;not null"`
	CreatedAt  time.Time        `gorm:"not null;default:now()"`
	FinishedAt *time.Time
}

// TableName 返回操作表名。
func (StorageQuotaOperation) TableName() string { return "storage_quota_operations" }

// StorageQuotaReservation 是一次操作在单个账号上的在途字节数。
type StorageQuotaReservation struct {
	OperationKey string                 `gorm:"primaryKey"`
	Operation    *StorageQuotaOperation `gorm:"foreignKey:OperationKey;constraint:OnDelete:CASCADE"`
	UserID       uint64                 `gorm:"primaryKey;autoIncrement:false;index:storage_quota_reservations_user"`
	User         *User                  `gorm:"foreignKey:UserID;constraint:OnDelete:CASCADE"`
	Bytes        int64                  `gorm:"not null;check:storage_quota_reservations_bytes_check,bytes > 0"`
	PolicyID     uint64                 `gorm:"not null"`
	Policy       *StorageQuotaPolicy    `gorm:"foreignKey:PolicyID"`
}

// TableName 返回预留表名。
func (StorageQuotaReservation) TableName() string { return "storage_quota_reservations" }

// StorageQuotaWrite 持久化对象位置，使进程重启后仍可补偿。
type StorageQuotaWrite struct {
	StorageKey        string                 `gorm:"primaryKey"`
	StorageID         uint64                 `gorm:"not null;index:storage_quota_writes_storage,where:cleaned_at IS NULL"`
	UserID            uint64                 `gorm:"not null"`
	OperationKey      string                 `gorm:"not null;unique"`
	Operation         *StorageQuotaOperation `gorm:"foreignKey:OperationKey"`
	ParentTaskID      *uint64
	ParentBytes       int64 `gorm:"not null;default:0"`
	ParentPolicyID    *uint64
	CleanupAfter      time.Time `gorm:"not null;index:storage_quota_writes_cleanup,where:cleaned_at IS NULL"`
	CleanupToken      string    `gorm:"not null;default:''"`
	CleanupLeaseUntil *time.Time
	CleanedAt         *time.Time
}

// TableName 返回素材写入记录表名。
func (StorageQuotaWrite) TableName() string { return "storage_quota_writes" }

// StorageQuotaDelegation 对应保留的历史授权表，当前配额管理权限按管理员角色判定。
type StorageQuotaDelegation struct {
	AdminID uint64 `gorm:"primaryKey;autoIncrement:false"`
	Admin   *User  `gorm:"foreignKey:AdminID;constraint:OnDelete:CASCADE"`
	UserID  uint64 `gorm:"primaryKey;autoIncrement:false"`
	User    *User  `gorm:"foreignKey:UserID;constraint:OnDelete:CASCADE"`
}

// TableName 返回委托授权表名。
func (StorageQuotaDelegation) TableName() string { return "storage_quota_delegations" }

// StorageCopyPermission 保留历史授权表映射，当前副本交付不再读取该表。
type StorageCopyPermission struct {
	RecipientID uint64 `gorm:"primaryKey;autoIncrement:false"`
	Recipient   *User  `gorm:"foreignKey:RecipientID;constraint:OnDelete:CASCADE"`
	SenderID    uint64 `gorm:"primaryKey;autoIncrement:false;check:storage_copy_permissions_check,recipient_id <> sender_id"`
	Sender      *User  `gorm:"foreignKey:SenderID;constraint:OnDelete:CASCADE"`
}

// TableName 返回发送授权表名。
func (StorageCopyPermission) TableName() string { return "storage_copy_permissions" }
