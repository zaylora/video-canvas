package repository

import (
	"context"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"video-canvas/internal/model"
)

// ProductPluginRepository 保存实例插件和安装包。
type ProductPluginRepository struct{ db *gorm.DB }

// NewProductPluginRepository 创建实例插件仓库。
func NewProductPluginRepository(db *gorm.DB) *ProductPluginRepository {
	return &ProductPluginRepository{db: db}
}

// WithTx 在单一事务中更新插件、安装包和审计记录。
func (r *ProductPluginRepository) WithTx(ctx context.Context, fn func(*ProductPluginRepository) error) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		return fn(NewProductPluginRepository(tx))
	})
}

// SaveUpload 替换当前管理员的待确认包，并清理其他已过期包。
func (r *ProductPluginRepository) SaveUpload(ctx context.Context, upload model.ProductPluginUpload, now time.Time) error {
	return r.WithTx(ctx, func(tx *ProductPluginRepository) error {
		db := tx.db.WithContext(ctx)
		if err := db.Where("expires_at <= ?", now).Delete(&model.ProductPluginUpload{}).Error; err != nil {
			return err
		}
		return db.Clauses(clause.OnConflict{UpdateAll: true}).Create(&upload).Error
	})
}

// FindUpload 仅按上传管理员、令牌和过期时间查包，找不到返回 ErrNotFound。
func (r *ProductPluginRepository) FindUpload(ctx context.Context, actor uint64, token string, now time.Time) (model.ProductPluginUpload, error) {
	var upload model.ProductPluginUpload
	err := r.db.WithContext(ctx).Where("actor_id = ? AND token = ? AND expires_at > ?", actor, token, now).Take(&upload).Error
	return upload, translate(err)
}

// DeleteUpload 消费当前管理员的预检令牌，已被替换时返回 ErrNotFound。
func (r *ProductPluginRepository) DeleteUpload(ctx context.Context, actor uint64, token string) error {
	result := r.db.WithContext(ctx).Where("actor_id = ? AND token = ?", actor, token).Delete(&model.ProductPluginUpload{})
	if result.Error == nil && result.RowsAffected == 0 {
		return ErrNotFound
	}
	return result.Error
}

// Find 查插件当前指针，找不到返回 ErrNotFound。
func (r *ProductPluginRepository) Find(ctx context.Context, pluginID string) (model.ProductPlugin, error) {
	var record model.ProductPlugin
	err := r.db.WithContext(ctx).Where("plugin_id = ?", pluginID).Take(&record).Error
	return record, translate(err)
}

// List 返回当前登记的插件。
func (r *ProductPluginRepository) List(ctx context.Context) ([]model.ProductPlugin, error) {
	records := []model.ProductPlugin{}
	err := r.db.WithContext(ctx).Where("active <> ''").Order("plugin_id").Find(&records).Error
	return records, err
}

// Versions 仅返回插件版本的元数据。
func (r *ProductPluginRepository) Versions(ctx context.Context, pluginID string) ([]model.ProductPluginVersion, error) {
	records := []model.ProductPluginVersion{}
	err := r.db.WithContext(ctx).Omit("archive").Where("plugin_id = ?", pluginID).Order("version").Find(&records).Error
	return records, err
}

// FindVersion 按插件和版本查询。只有后台校验已批准版本时才省略账号。
func (r *ProductPluginRepository) FindVersion(ctx context.Context, pluginID, version string, user *uint64) (model.ProductPluginVersion, error) {
	var record model.ProductPluginVersion
	query := r.db.WithContext(ctx).Where("product_plugin_versions.plugin_id = ? AND version = ?", pluginID, version)
	if user != nil {
		// 在读取归档的同一条语句中复核活动版本、分发方式和当前账号的确认摘要。
		query = query.Joins("JOIN product_plugins p ON p.plugin_id = product_plugin_versions.plugin_id AND p.active = version AND p.enabled").
			Where("(NOT p.personal OR EXISTS (SELECT 1 FROM personal_apps a WHERE a.user_id = ? AND a.plugin_id = p.plugin_id AND a.digest = product_plugin_versions.digest))", *user)
	}
	err := query.Take(&record).Error
	return record, translate(err)
}

// WriteVersion 插入不可变版本，同插件同版已存在时返回 ErrDuplicate。
func (r *ProductPluginRepository) WriteVersion(ctx context.Context, record model.ProductPluginVersion) error {
	result := r.db.WithContext(ctx).Clauses(clause.OnConflict{DoNothing: true}).Create(&record)
	if result.Error == nil && result.RowsAffected == 0 {
		return ErrDuplicate
	}
	return result.Error
}

// WriteState 在预期修订仍匹配时更新活动指针，否则返回 ErrRevisionConflict。
func (r *ProductPluginRepository) WriteState(ctx context.Context, record model.ProductPlugin) error {
	db := r.db.WithContext(ctx)
	if record.Revision == 1 {
		return productPluginCAS(db.Clauses(clause.OnConflict{DoNothing: true}).Create(&record))
	}
	return productPluginCAS(db.Model(&model.ProductPlugin{}).
		Where("plugin_id = ? AND revision = ?", record.PluginID, record.Revision-1).
		Select("active", "enabled", "revision", "personal").Updates(&record))
}

func productPluginCAS(result *gorm.DB) error {
	if result.Error == nil && result.RowsAffected == 0 {
		return ErrRevisionConflict
	}
	return result.Error
}

// DeleteVersions 删除卸载插件的包和版本元数据。
func (r *ProductPluginRepository) DeleteVersions(ctx context.Context, pluginID string) error {
	db := r.db.WithContext(ctx)
	if err := db.Where("plugin_id = ?", pluginID).Delete(&model.PersonalApp{}).Error; err != nil {
		return err
	}
	return db.Where("plugin_id = ?", pluginID).Delete(&model.ProductPluginVersion{}).Error
}

// Audit 写入实例插件的管理操作记录。
func (r *ProductPluginRepository) Audit(ctx context.Context, audit model.AdminAuditLog) error {
	return r.db.WithContext(ctx).Create(&audit).Error
}
