package model

import "time"

// ProductPlugin 是实例级的活动版本指针。卸载后保留修订，避免旧请求覆盖新安装。
type ProductPlugin struct {
	Personal bool   `gorm:"not null;default:false" json:"personal"`
	PluginID string `gorm:"primaryKey" json:"pluginId"`
	Active   string `gorm:"not null" json:"active"`
	Enabled  bool   `gorm:"not null" json:"enabled"`
	Revision uint64 `gorm:"not null" json:"revision"`
}

// TableName 返回 ProductPlugin 的表名。
func (ProductPlugin) TableName() string { return "product_plugins" }

// ProductPluginVersion 保存已经确认权限的不可变安装包。
type ProductPluginVersion struct {
	PluginID string   `gorm:"primaryKey" json:"-"`
	Version  string   `gorm:"primaryKey" json:"version"`
	Digest   string   `gorm:"not null" json:"digest"`
	Manifest JSONText `gorm:"not null" json:"manifest"`
	Archive  []byte   `gorm:"not null" json:"-"`
}

// TableName 返回 ProductPluginVersion 的表名。
func (ProductPluginVersion) TableName() string { return "product_plugin_versions" }

// ProductPluginUpload 每个管理员至多有一条待确认的预检结果。
type ProductPluginUpload struct {
	ActorID   uint64    `gorm:"primaryKey;autoIncrement:false"`
	Token     string    `gorm:"not null"`
	Revision  uint64    `gorm:"not null"`
	ExpiresAt time.Time `gorm:"not null"`
	Archive   []byte    `gorm:"not null"`
}

// TableName 返回 ProductPluginUpload 的表名。
func (ProductPluginUpload) TableName() string { return "product_plugin_uploads" }

// PersonalApp 记录账号明确选择的插件摘要。每个账号对同一插件只保留一个选择。
type PersonalApp struct {
	UserID   uint64 `gorm:"primaryKey;autoIncrement:false"`
	PluginID string `gorm:"primaryKey;index"`
	Digest   string `gorm:"not null"`
}

// TableName 返回个人应用关联表名。
func (PersonalApp) TableName() string { return "personal_apps" }
