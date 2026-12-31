package model

import (
	"time"

	"gorm.io/datatypes"
)

// DramaCanvasImport 是独立画布创建的持久收据，数据及快照只向发起者开放。
type DramaCanvasImport struct {
	ID            uint64 `gorm:"primaryKey"`
	UserID        uint64 `gorm:"not null;uniqueIndex:uk_drama_canvas_import_key,priority:1;index:idx_drama_canvas_import_source,priority:1"`
	DramaID       uint64 `gorm:"not null;index:idx_drama_canvas_import_source,priority:2"`
	RequestKey    string `gorm:"size:64;not null;uniqueIndex:uk_drama_canvas_import_key,priority:2"`
	RequestDigest string `gorm:"size:64;not null"`
	Title         string `gorm:"size:255;not null"`
	Status        string `gorm:"size:16;not null"`
	CanvasID      *uint64
	Report        datatypes.JSON `gorm:"type:jsonb;not null"`
	Snapshot      datatypes.JSON `gorm:"type:jsonb"`
	AssetIDs      datatypes.JSON `gorm:"type:jsonb"`
	ErrorCode     int            `gorm:"not null;default:0"`
	CreatedAt     time.Time
	UpdatedAt     time.Time
}

// TableName 返回创建收据表名。
func (DramaCanvasImport) TableName() string { return "drama_canvas_imports" }

// DramaCanvasImportScope 指定剧集和内容。未提供 content 时采用完整范围。
type DramaCanvasImportScope struct {
	Episodes []int    `json:"episodes" binding:"max=500,dive,min=1"`
	Content  []string `json:"content" binding:"max=4,dive,oneof=script assets media timeline"`
	Grouping string   `json:"grouping" binding:"omitempty,oneof=episode assetType hybrid workflow preserve none"`
}

// CreateDramaCanvasImportReq 通过已确认的范围和预览受理一次创建。
type CreateDramaCanvasImportReq struct {
	DramaCanvasImportScope
	Title        string `json:"title" binding:"required,max=255"`
	PreviewToken string `json:"preview_token" binding:"required,max=160"`
	RequestKey   string `json:"request_key" binding:"required,min=16,max=64"`
	ReportDigest string `json:"report_digest" binding:"omitempty,len=64,hexadecimal"`
}
