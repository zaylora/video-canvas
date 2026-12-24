package model

import "time"

// MarketIdentity 保存本地实例的唯一商城凭据，禁止把密文返回给前端。
type MarketIdentity struct {
	ID          int    `gorm:"type:integer;primaryKey;autoIncrement:false;check:plugin_market_identity_id_check,id = 1"`
	Origin      string `gorm:"not null"`
	Secret      []byte `gorm:"not null" json:"-"`
	Nonce       []byte `gorm:"not null" json:"-"`
	AccountMask string `gorm:"not null;default:''"`
}

// TableName 指定实例凭据表。
func (MarketIdentity) TableName() string { return "plugin_market_identity" }

// MarketPrompt 记录管理员首次收到商城连接提示的时间。
type MarketPrompt struct {
	ActorID uint64    `gorm:"primaryKey;autoIncrement:false"`
	SeenAt  time.Time `gorm:"not null;default:now()"`
}

// TableName 指定商城连接提示记录表。
func (MarketPrompt) TableName() string { return "plugin_market_prompts" }
