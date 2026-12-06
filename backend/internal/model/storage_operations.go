package model

import "time"

// StorageDependencies counts objects, configuration references and unfinished work for one bucket.
type StorageDependencies struct {
	Assets         int64 `json:"assets"`
	Uploads        int64 `json:"uploads"`
	PendingWrites  int64 `json:"pending_writes"`
	Generation     int64 `json:"generation"`
	Compositions   int64 `json:"compositions"`
	Avatars        int64 `json:"avatars"`
	Presets        int64 `json:"presets"`
	Skills         int64 `json:"skills"`
	Processors     int64 `json:"processors"`
	DeliveryStages int64 `json:"delivery_stages"`
	MediaDrafts    int64 `json:"media_drafts"`
}

// Total 返回各类退役阻塞项的总数。
func (d StorageDependencies) Total() int64 {
	return d.Assets + d.Uploads + d.PendingWrites + d.Generation + d.Compositions + d.Avatars + d.Presets + d.Skills + d.Processors + d.DeliveryStages + d.MediaDrafts
}

// StorageSwitch 保存预检指纹与提交后的切换版本。
type StorageSwitch struct {
	Token            string     `gorm:"primaryKey" json:"token"`
	ActorID          uint64     `gorm:"not null" json:"-"`
	SourceID         uint64     `gorm:"not null" json:"source_id"`
	TargetID         uint64     `gorm:"not null" json:"target_id"`
	TargetVersion    int        `gorm:"not null" json:"target_version"`
	ObservedRevision int64      `gorm:"not null" json:"observed_revision"`
	Revision         int64      `gorm:"not null;default:0;uniqueIndex:idx_storage_switches_revision,where:revision > 0" json:"revision"`
	Kind             string     `gorm:"not null" json:"kind"`
	Probe            JSONText   `gorm:"type:jsonb;not null" json:"probe"`
	CheckedAt        time.Time  `gorm:"not null" json:"checked_at"`
	ExpiresAt        time.Time  `gorm:"not null" json:"expires_at"`
	CommittedAt      *time.Time `json:"committed_at"`
}

// StorageHealthCheck 保存指定配置版本的最近分项检测。
type StorageHealthCheck struct {
	StorageID uint64    `gorm:"primaryKey;autoIncrement:false" json:"storage_id"`
	Version   int       `gorm:"not null" json:"version"`
	CheckedAt time.Time `gorm:"not null" json:"checked_at"`
	Result    JSONText  `gorm:"type:json;not null" json:"result"`
}

// StorageUsageSample 是桶在 UTC 日期的登记容量快照。
type StorageUsageSample struct {
	StorageID uint64    `gorm:"primaryKey;autoIncrement:false" json:"-"`
	SampleDay time.Time `gorm:"type:date;primaryKey" json:"-"`
	Bytes     int64     `gorm:"not null" json:"bytes"`
	SampledAt time.Time `gorm:"not null" json:"sampled_at"`
}

// StorageAlertSetting 是桶级容量与净增长告警阈值，零代表关闭。
type StorageAlertSetting struct {
	StorageID     uint64 `gorm:"primaryKey;autoIncrement:false" json:"storage_id"`
	CapacityBytes int64  `gorm:"not null;default:0" json:"capacity_bytes"`
	GrowthBytes   int64  `gorm:"not null;default:0" json:"growth_bytes"`
}

// StorageInstanceObservation records the default observed through the runtime registry.
type StorageInstanceObservation struct {
	ID         string    `gorm:"primaryKey" json:"id"`
	Hostname   string    `gorm:"not null" json:"hostname"`
	Worker     bool      `gorm:"not null;default:false" json:"worker"`
	StorageID  uint64    `gorm:"not null" json:"storage_id"`
	Revision   int64     `gorm:"not null" json:"revision"`
	ObservedAt time.Time `gorm:"not null;index" json:"observed_at"`
}
