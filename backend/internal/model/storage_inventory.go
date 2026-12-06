package model

import "time"

// StorageInventoryFilter 筛选计入配额的本人素材，游标按大小与 ID 排序。
type StorageInventoryFilter struct {
	Kind        string `form:"kind" binding:"omitempty,oneof=image video audio"`
	Source      string `form:"source" binding:"omitempty,oneof=upload generated"`
	MinBytes    int64  `form:"min_bytes" binding:"min=0"`
	BeforeBytes int64  `form:"before_bytes" binding:"required_with=BeforeID,min=0"`
	BeforeID    uint64 `form:"before_id" binding:"required_with=BeforeBytes"`
}

// StorageInventoryItem 是已登记素材的容量元数据，后台不返回素材标识和名称。
type StorageInventoryItem struct {
	ID        uint64    `json:"id,string,omitempty"`
	FileName  string    `json:"file_name,omitempty"`
	ByteSize  int64     `json:"byte_size,string"`
	Kind      string    `json:"kind"`
	Source    string    `json:"source"`
	CreatedAt time.Time `json:"created_at"`
}

// AccountStorageMaterialFilter 定义账号素材清单的筛选条件及续页位置。
type AccountStorageMaterialFilter struct {
	Kind        string `form:"kind" binding:"omitempty,oneof=image video audio text other"`
	Source      string `form:"source" binding:"omitempty,oneof=upload generated"`
	State       string `form:"state" binding:"omitempty,oneof=eligible protected trashed deleting failed"`
	MinBytes    int64  `form:"min_bytes" binding:"min=0"`
	BeforeBytes *int64 `form:"before_bytes" binding:"required_with=BeforeID,omitempty,min=0"`
	BeforeID    uint64 `form:"before_id" binding:"required_with=BeforeBytes"`
}

// AccountStorageMaterial 是面向管理员的脱敏素材占用记录。
type AccountStorageMaterial struct {
	AssetID     uint64    `json:"asset_id,string"`
	StorageName string    `json:"storage_name"`
	ByteSize    int64     `json:"byte_size,string"`
	Kind        string    `json:"kind"`
	Source      string    `json:"source"`
	State       string    `json:"state"`
	Reason      string    `json:"reason"`
	CreatedAt   time.Time `json:"created_at"`
}

// AccountStorageMaterialPage 包含一页记录及是否还有下一页。
type AccountStorageMaterialPage struct {
	Items   []AccountStorageMaterial `json:"items"`
	HasMore bool                     `json:"has_more"`
}
