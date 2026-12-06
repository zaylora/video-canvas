package model

import "time"

// 素材来源。
const (
	AssetSourceUpload    = "upload"    // 用户上传
	AssetSourceGenerated = "generated" // 生成任务产物
	AssetSourceOfficial  = "official"  // 官方参考音色（系统公共，user_id=0，文件在公网地址上，不在平台存储里）
)

// Asset 素材：用户上传或生成任务转存后的产物。只存 StorageKey，URL 由存储实现按策略生成。
type Asset struct {
	CanvasUploadID         uint64  `gorm:"not null;default:0" json:"-"`
	CanvasUploadEpoch      uint64  `gorm:"not null;default:0" json:"-"`
	CanvasUploadActor      uint64  `gorm:"not null;default:0" json:"-"`
	ExpectedStorageVersion int     `gorm:"-" json:"-"`
	ID                     uint64  `gorm:"primaryKey;index:idx_assets_user_source_kind_created,priority:5,sort:desc" json:"id"`                                                // 素材 ID
	UserID                 uint64  `gorm:"not null;index;index:idx_assets_user_source_kind_created,priority:1" json:"user_id"`                                                 // 所属用户；后一个索引给生成历史按用户翻页
	Kind                   string  `gorm:"size:16;not null;index:idx_assets_user_source_kind_created,priority:3" json:"kind"`                                                  // image / video / audio
	StorageID              uint64  `gorm:"not null;default:0;index" json:"-"`                                                                                                  // 所在存储（storage_configs.id）；读取、签名、删除都按它找存储
	StorageKey             string  `gorm:"size:512;not null;uniqueIndex" json:"-"`                                                                                             // 存储内的对象 key，全局唯一（/files/<key> 靠它反查素材）
	MimeType               string  `gorm:"size:128;not null" json:"mime_type"`                                                                                                 // MIME 类型
	ByteSize               int64   `gorm:"not null;default:0" json:"byte_size"`                                                                                                // 文件大小（字节）
	Width                  int     `json:"width"`                                                                                                                              // 宽度（像素），图片/视频有效
	Height                 int     `json:"height"`                                                                                                                             // 高度（像素），图片/视频有效
	DurationMs             int64   `json:"duration_ms"`                                                                                                                        // 时长（毫秒），视频/音频有效
	Source                 string  `gorm:"size:16;not null;index:idx_assets_user_source_kind_created,priority:2" json:"source"`                                                // upload / generated
	TaskID                 *uint64 `gorm:"index;uniqueIndex:assets_generation_output_key,priority:1,where:task_id IS NOT NULL AND generation_output_key <> ''" json:"task_id"` // 生成产物对应的任务
	GenerationOutputKey    string  `gorm:"not null;default:'';uniqueIndex:assets_generation_output_key,priority:2" json:"-"`
	FileName               string  `gorm:"size:255;not null;default:''" json:"file_name"`                // 原始文件名
	Sha256                 string  `gorm:"size:64;not null;default:'';index:idx_assets_sha256" json:"-"` // 文件内容的 SHA-256（小写十六进制）；空串表示还没算，导入导出按它复用已有文件
	PublicURL              string  `gorm:"size:1024;not null;default:''" json:"-"`                       // 文件的公网地址；非空表示文件不在平台存储里（官方音色），读取直接用它，不走 storage_id / /files
	ThumbnailURL           string  `gorm:"size:1024;not null;default:''" json:"-"`                       // 缩略图的公网地址；空串表示没有缩略图
	// 公开音色的分类，取自官方素材库标签（年龄-性别-名字），供资产页与选择器筛选；普通素材为空串。
	// VoiceAge：child / teen / young / middle / older；VoiceGender：male / female；
	// VoiceLang：zh / en（没有官方字段：BytePlus=英文，方舟国内默认中文，个别英文声音人工标成 en）。
	VoiceAge    string    `gorm:"size:16;not null;default:''" json:"-"`
	VoiceGender string    `gorm:"size:8;not null;default:''" json:"-"`
	VoiceLang   string    `gorm:"size:8;not null;default:''" json:"-"`
	CreatedAt   time.Time `gorm:"index:idx_assets_user_source_kind_created,priority:4,sort:desc" json:"created_at"` // 创建时间
	// HistoryHiddenAt 用户在生成历史里删除的时间：只是不再出现在生成历史，素材与文件保留；nil 表示仍显示。
	HistoryHiddenAt *time.Time `json:"-"`
}

func (Asset) TableName() string { return "assets" }

// AssetView 返回给前端的素材信息，URL 由存储实现生成（可能是带过期时间的签名地址）。
type AssetView struct {
	ID           uint64 `json:"id"`               // 素材 ID
	Kind         string `json:"kind"`             // image / video / audio
	Source       string `json:"source,omitempty"` // upload / generated / official
	URL          string `json:"url"`              // 访问地址
	MimeType     string `json:"mime_type"`        // MIME 类型
	ByteSize     int64  `json:"byte_size"`        // 文件大小（字节）
	Width        int    `json:"width"`            // 宽度（像素）
	Height       int    `json:"height"`           // 高度（像素）
	DurationMs   int64  `json:"duration_ms"`      // 时长（毫秒）
	FileName     string `json:"file_name"`        // 原始文件名
	ThumbnailURL string `json:"thumbnail_url"`    // 缩略图地址；官方音色有，普通素材为空
	VoiceAge     string `json:"voice_age"`        // 公开音色的年龄段：child / teen / young / middle / older
	VoiceGender  string `json:"voice_gender"`     // 公开音色的性别：male / female
	VoiceLang    string `json:"voice_lang"`       // 公开音色的语言：zh / en
}

// AssetReferenceListView 是素材当前被画布和短剧片段使用的全部位置。
type AssetReferenceListView struct {
	Items             []AssetReferenceView `json:"items"`
	ConfirmationToken string               `json:"confirmation_token"`
}

// AssetReferenceView 描述一处当前画布数据或短剧片段中的音频素材引用。
type AssetReferenceView struct {
	AssetID      uint64 `json:"asset_id"`
	Type         string `json:"type"` // character_voice / audio_node / audio_parameter / timeline_audio / drama_segment_audio
	CanvasID     string `json:"canvas_id"`
	CanvasTitle  string `json:"canvas_title"`
	NodeID       string `json:"node_id"`
	NodeName     string `json:"node_name"`
	EpisodeNo    int    `json:"episode_no,omitempty"`
	SegmentID    string `json:"segment_id,omitempty"`
	SegmentNo    int    `json:"segment_no,omitempty"`
	ShotNo       int    `json:"shot_no,omitempty"`
	PromptSource string `json:"prompt_source,omitempty"` // segment_prompt / segment_adaptation
	PromptFormat string `json:"prompt_format,omitempty"` // h3 / generic
}

// DramaSegmentReferenceRow 是本人短剧当前片段与适配稿的引用扫描输入，不包含生成任务快照。
type DramaSegmentReferenceRow struct {
	CanvasID    uint64
	CanvasTitle string
	EpisodeNo   int
	SegmentID   uint64
	SegmentNo   int
	Prompt      string
	Adaptations []byte
}

// AssetAudioAvailabilityReq 批量查询当前用户能否读取的音色。
type AssetAudioAvailabilityReq struct {
	AssetIDs []uint64 `json:"asset_ids" binding:"omitempty,max=200,dive,min=1" label:"素材 ID 列表"`
}

// AssetAudioAvailabilityView 只返回不可用的素材 ID，不透露素材是否存在或归属。
type AssetAudioAvailabilityView struct {
	UnavailableIDs []uint64 `json:"unavailable_ids"`
}
