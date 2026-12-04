package model

// StorageUsage 汇总平台内已登记的素材及已知大小。
type StorageUsage struct {
	UsedBytes        int64 `json:"used_bytes,string"`
	AssetCount       int64 `json:"asset_count"`
	UnknownSizeCount int64 `json:"unknown_size_count"`
}
