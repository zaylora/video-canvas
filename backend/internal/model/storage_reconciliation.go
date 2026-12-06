package model

import "time"

// StorageReconciliationScan 指定对账存储、方向和游标。
type StorageReconciliationScan struct {
	StorageID uint64 `json:"storage_id" binding:"required"`
	Direction string `json:"direction" binding:"required,oneof=remote registered"`
	Cursor    string `json:"cursor" binding:"max=512"`
}

// StorageReconciliationResult 记录本页扫描结果与续扫游标。
type StorageReconciliationResult struct {
	ScanID        uint64 `json:"scan_id,string"`
	NextCursor    string `json:"next_cursor"`
	Checked       int    `json:"checked"`
	VersionStatus string `json:"version_status"`
}

// StorageReconciliationFinding 展示一个异常及其复查记录。
type StorageReconciliationFinding struct {
	ID         uint64     `json:"id,string"`
	StorageID  uint64     `json:"storage_id"`
	ObjectKey  string     `json:"object_key"`
	Kind       string     `json:"kind"`
	AssetID    uint64     `json:"asset_id,string"`
	UserID     uint64     `json:"user_id,string"`
	ByteSize   int64      `json:"byte_size,string"`
	Detail     string     `json:"detail"`
	SeenAt     time.Time  `json:"seen_at"`
	Sightings  int        `json:"sightings"`
	ScanID     uint64     `json:"scan_id,string"`
	ResolvedAt *time.Time `json:"resolved_at"`
	ReviewedAt *time.Time `json:"reviewed_at"`
	ReviewNote string     `json:"review_note"`
}

// StorageReconciliationFilter 限定对账工作台的查询范围。
type StorageReconciliationFilter struct {
	StorageID uint64 `form:"storage_id"`
	UserID    uint64 `form:"user_id"`
	Before    uint64 `form:"before"`
	Kind      string `form:"kind" binding:"omitempty,oneof=orphan missing size_mismatch versioning visibility_unknown"`
}
