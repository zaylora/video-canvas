package repository

import (
	"context"

	"gorm.io/gorm/clause"

	"video-canvas/internal/model"
)

// AppEntry 是活动版本及当前账号的选择，不读取插件代码。
type AppEntry struct {
	PluginID string
	Version  string
	Manifest model.JSONText
	Digest   string
	Revision uint64
	Personal bool
	Added    bool
}

// AppEntries 在同一快照中读取有效版本与当前账号的选择，避免逐个查询版本。
func (r *ProductPluginRepository) AppEntries(ctx context.Context, user uint64, id string) ([]AppEntry, error) {
	db := r.db.WithContext(ctx).Table("product_plugins AS p").
		Select("p.plugin_id, v.version, v.manifest, v.digest, p.revision, p.personal, (p.personal AND a.user_id IS NOT NULL) AS added").
		Joins("JOIN product_plugin_versions v ON v.plugin_id=p.plugin_id AND v.version=p.active").
		Joins("LEFT JOIN personal_apps a ON a.user_id=? AND a.plugin_id=p.plugin_id AND a.digest=v.digest", user).
		Where("p.enabled AND p.active <> '' AND octet_length(v.archive)>0")
	if id != "" {
		db = db.Where("p.plugin_id=?", id)
	}
	var rows []AppEntry
	err := db.Order("p.plugin_id").Scan(&rows).Error
	return rows, err
}

// SelectApp 锁定活动指针后核对摘要和修订，避免并发切换版本时写入过期选择。
func (r *ProductPluginRepository) SelectApp(ctx context.Context, app model.PersonalApp, revision uint64, add bool) error {
	return r.WithTx(ctx, func(tx *ProductPluginRepository) error {
		db := tx.db.WithContext(ctx)
		var state model.ProductPlugin
		err := db.Clauses(clause.Locking{Strength: "SHARE"}).
			Where("plugin_id=? AND enabled AND personal AND revision=?", app.PluginID, revision).
			Where("EXISTS (SELECT 1 FROM product_plugin_versions v WHERE v.plugin_id=product_plugins.plugin_id AND v.version=product_plugins.active AND v.digest=? AND octet_length(v.archive)>0)", app.Digest).
			Take(&state).Error
		if err != nil {
			return translate(err)
		}
		if !add {
			return db.Where("user_id=? AND plugin_id=? AND digest=?", app.UserID, app.PluginID, app.Digest).Delete(&model.PersonalApp{}).Error
		}
		return db.Clauses(clause.OnConflict{
			Columns:   []clause.Column{{Name: "user_id"}, {Name: "plugin_id"}},
			DoUpdates: clause.AssignmentColumns([]string{"digest"}),
		}).Create(&app).Error
	})
}

// AppVersions 只读取当前上架修订的版本元数据，排除归档和脚本。
func (r *ProductPluginRepository) AppVersions(ctx context.Context, id string, revision uint64) ([]model.ProductPluginVersion, error) {
	var rows []model.ProductPluginVersion
	err := r.db.WithContext(ctx).Table("product_plugin_versions AS v").Select("v.version, v.digest").
		Joins("JOIN product_plugins p ON p.plugin_id=v.plugin_id AND p.enabled AND p.revision=?", revision).
		Where("v.plugin_id=? AND octet_length(v.archive)>0", id).Order("v.version").Scan(&rows).Error
	return rows, err
}
