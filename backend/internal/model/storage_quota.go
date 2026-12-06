package model

import "time"

// StorageQuotaPlan 定义一个可按稳定标识分配的额度套餐。
type StorageQuotaPlan struct {
	Name     string `json:"name"`
	Bytes    int64  `json:"bytes,string"`
	Archived bool   `json:"archived"`
}

// StorageQuotaPolicy 记录全站默认值和套餐的一个版本。
type StorageQuotaPolicy struct {
	ID                 uint64                      `gorm:"primaryKey;index:storage_quota_policy_effective,priority:2,sort:desc,where:state = 'published'" json:"id"`
	State              string                      `gorm:"not null;check:storage_quota_policies_state_check,state IN ('draft','published','cancelled');uniqueIndex:storage_quota_single_draft,where:state = 'draft'" json:"state"`
	BaseID             uint64                      `gorm:"not null;default:0" json:"base_id"`
	DefaultBytes       *int64                      `gorm:"check:storage_quota_policies_default_bytes_check,default_bytes >= 0" json:"default_bytes,string"`
	Plans              map[string]StorageQuotaPlan `gorm:"type:jsonb;serializer:json;not null;default:'{}'" json:"plans"`
	ActorID            uint64                      `gorm:"not null" json:"actor_id"`
	Reason             string                      `gorm:"not null" json:"reason"`
	CreatedAt          time.Time                   `gorm:"not null;default:now()" json:"created_at"`
	EffectiveAt        *time.Time                  `gorm:"index:storage_quota_policy_effective,priority:1,sort:desc" json:"effective_at"`
	PreviewID          string                      `gorm:"not null;default:''" json:"-"`
	PreviewActorID     *uint64                     `json:"-"`
	PreviewAt          *time.Time                  `json:"-"`
	PreviewEffectiveAt *time.Time                  `json:"-"`
}

// TableName 返回存储配额使用的数据库表名。
func (StorageQuotaPolicy) TableName() string { return "storage_quota_policies" }

// StorageQuotaEntitlement 记录账号的长期配置和临时扩容。
type StorageQuotaEntitlement struct {
	UserID         uint64     `gorm:"primaryKey;autoIncrement:false" json:"user_id"`
	User           *User      `gorm:"foreignKey:UserID;constraint:OnDelete:CASCADE" json:"-"`
	Revision       uint64     `gorm:"not null;check:storage_quota_entitlements_revision_check,revision > 0" json:"revision"`
	PlanKey        string     `gorm:"not null;default:''" json:"plan_key"`
	OverrideBytes  *int64     `gorm:"check:storage_quota_entitlements_override_bytes_check,override_bytes >= 0" json:"override_bytes,string"`
	GrantBytes     int64      `gorm:"not null;default:0;check:storage_quota_entitlements_grant_bytes_check,grant_bytes >= 0" json:"grant_bytes,string"`
	GrantExpiresAt *time.Time `gorm:"check:storage_quota_entitlements_check,(grant_bytes > 0) = (grant_expires_at IS NOT NULL)" json:"grant_expires_at"`
}

// TableName 返回存储配额使用的数据库表名。
func (StorageQuotaEntitlement) TableName() string { return "storage_quota_entitlements" }

// StorageQuotaSnapshot 汇总同一时点的有效额度、已用和预留。
type StorageQuotaSnapshot struct {
	StorageUsage
	PolicyID       uint64     `json:"policy_id"`
	Source         string     `json:"source"`
	LimitBytes     *int64     `json:"limit_bytes,string"`
	ReservedBytes  int64      `json:"reserved_bytes,string"`
	AvailableBytes *int64     `json:"available_bytes,string"`
	GrantExpiresAt *time.Time `json:"grant_expires_at"`
	Enforced       bool       `json:"enforced"`
	CheckedAt      time.Time  `json:"checked_at"`
}

// StorageQuotaPolicies 汇总当前策略的各个发布阶段。
type StorageQuotaPolicies struct {
	Active  StorageQuotaPolicy   `json:"active"`
	Draft   *StorageQuotaPolicy  `json:"draft"`
	Pending *StorageQuotaPolicy  `json:"pending"`
	History []StorageQuotaPolicy `json:"history"`
}

// StorageQuotaPreview 保存发布前的影响预估与确认期限。
type StorageQuotaPreview struct {
	ID             string     `json:"id"`
	EffectiveAt    *time.Time `json:"effective_at"`
	ExpiresAt      time.Time  `json:"expires_at"`
	Affected       int64      `json:"affected"`
	NewlyOverLimit int64      `json:"newly_over_limit"`
	WithInFlight   int64      `json:"with_in_flight"`
}

// StorageQuotaAudit 记录操作者、原因和配额变更前后的值。
type StorageQuotaAudit struct {
	ID           uint64         `gorm:"primaryKey;index:storage_quota_audit_user,priority:2,sort:desc" json:"id"`
	ActorID      uint64         `gorm:"not null" json:"actor_id"`
	TargetUserID *uint64        `gorm:"index:storage_quota_audit_user,priority:1" json:"target_user_id"`
	Action       string         `gorm:"not null" json:"action"`
	Reason       string         `gorm:"not null" json:"reason"`
	BeforeValue  map[string]any `gorm:"type:jsonb;serializer:json" json:"before_value"`
	AfterValue   map[string]any `gorm:"type:jsonb;serializer:json" json:"after_value"`
	CreatedAt    time.Time      `gorm:"not null;default:now()" json:"created_at"`
}

// TableName 返回存储配额使用的数据库表名。
func (StorageQuotaAudit) TableName() string { return "storage_quota_audit" }

// StorageQuotaDraftRequest 携带保存草稿的编辑内容及期望修订。
type StorageQuotaDraftRequest struct {
	DraftID      uint64                      `json:"draft_id"`
	BaseID       uint64                      `json:"base_id" binding:"required"`
	DefaultBytes *int64                      `json:"default_bytes,string"`
	Plans        map[string]StorageQuotaPlan `json:"plans"`
	Reason       string                      `json:"reason" binding:"required"`
}

// StorageQuotaPreviewRequest 指定需要预览的草稿和计划时间。
type StorageQuotaPreviewRequest struct {
	DraftID     uint64     `json:"draft_id" binding:"required"`
	EffectiveAt *time.Time `json:"effective_at"`
}

// StorageQuotaPublishRequest 携带发布所需的草稿、预览凭证和理由。
type StorageQuotaPublishRequest struct {
	DraftID   uint64 `json:"draft_id" binding:"required"`
	PreviewID string `json:"preview_id" binding:"required"`
	Reason    string `json:"reason" binding:"required"`
}

// StorageQuotaAccount 合并一个账号的设置和实时配额。
type StorageQuotaAccount struct {
	Entitlement StorageQuotaEntitlement `json:"entitlement"`
	Quota       StorageQuotaSnapshot    `json:"quota"`
}

// StorageQuotaAccountRequest 携带变更后的账号配额设置和原因。
type StorageQuotaAccountRequest struct {
	StorageQuotaEntitlement
	Reason           string  `json:"reason" binding:"required"`
	ExpectedPolicyID *uint64 `json:"expected_policy_id" binding:"omitempty,gt=0"`
}

// StoragePendingWrite 描述一次待补偿的存储写入及其租约。
type StoragePendingWrite struct {
	StorageID    uint64
	StorageKey   string
	OperationKey string
	CleanupToken string
}
