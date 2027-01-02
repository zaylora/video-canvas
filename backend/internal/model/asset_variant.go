package model

import "time"

// 素材变体类型。
const (
	AssetVariantThumb    = "thumb"
	AssetVariantPoster   = "poster"
	AssetVariantOverview = "overview" // 从该素材的标准缩略图或封面派生，独立对象键
)

// 素材变体状态。
const (
	AssetVariantNotNeeded = "not_needed"
	AssetVariantPending   = "pending"
	AssetVariantRunning   = "running"
	AssetVariantReady     = "ready"
	AssetVariantFailed    = "failed"
)

// AssetVariant 是素材缩略图或视频首帧的预生成状态。
// 派生图片本身存储在 storage_id/storage_key 指向的对象存储中，表里只记录状态和定位信息。
type AssetVariant struct {
	ID          uint64     `gorm:"primaryKey" json:"id"`
	AssetID     uint64     `gorm:"not null;uniqueIndex:uk_asset_variant" json:"asset_id"`
	Variant     string     `gorm:"size:16;not null;uniqueIndex:uk_asset_variant" json:"variant"`
	Status      string     `gorm:"size:16;not null;index" json:"status"`
	StorageID   uint64     `gorm:"not null;index" json:"storage_id"`
	StorageKey  string     `gorm:"size:512;not null;default:''" json:"storage_key"`
	Attempts    int        `gorm:"not null;default:0" json:"attempts"`
	LastError   string     `gorm:"size:512;not null;default:''" json:"last_error"`
	NextAttempt *time.Time `gorm:"column:next_attempt_at" json:"next_attempt_at"`
	CreatedAt   time.Time  `json:"created_at"`
	UpdatedAt   time.Time  `json:"updated_at"`
}

// TableName 返回表名。
func (AssetVariant) TableName() string { return "asset_variants" }
