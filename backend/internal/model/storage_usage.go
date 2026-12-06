package model

// StorageUsage 汇总平台内已登记的素材及已知大小。
type StorageUsage struct {
	UsedBytes        int64                  `json:"used_bytes,string"`
	AssetCount       int64                  `json:"asset_count"`
	UnknownSizeCount int64                  `json:"unknown_size_count"`
	Breakdown        *StorageUsageBreakdown `json:"breakdown,omitempty" gorm:"-"`
}

// StorageUsageCategory 汇总一种素材类别的登记用量。
type StorageUsageCategory struct {
	Kind             string `json:"kind"`
	UsedBytes        int64  `json:"used_bytes,string"`
	AssetCount       int64  `json:"asset_count"`
	UnknownSizeCount int64  `json:"unknown_size_count"`
}

// StorageUsageBreakdown 分开记录已登记存储素材和外链引用。
type StorageUsageBreakdown struct {
	Categories             []StorageUsageCategory `json:"categories"`
	ExternalReferenceCount int64                  `json:"external_reference_count"`
}
