package repository

import (
	"context"
	"errors"
	"fmt"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"video-canvas/internal/model"
)

// TakeOverUploadedPlugin 只有运维确认的最新版本仍匹配、全部旧版本都无引用时才接管。
// 版本归档、来源切换和登记在同一事务中完成，保留原有启停状态。
func (r *AIPluginRepository) TakeOverUploadedPlugin(ctx context.Context, approvedID uint64, name string, v *model.AIPluginVersion) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var p model.AIPlugin
		lock := clause.Locking{Strength: "UPDATE"}
		if err := tx.Clauses(lock).Where("key = ?", v.PluginKey).Take(&p).Error; err != nil {
			return translate(err)
		}
		if p.Source != model.PluginSourceUploaded {
			return errors.New("插件来源已变更，请重新检查")
		}
		var ids []uint64
		if err := tx.Model(&model.AIPluginVersion{}).Clauses(lock).Where("plugin_key = ?", p.Key).Order("id ASC").Pluck("id", &ids).Error; err != nil {
			return err
		}
		if len(ids) == 0 || ids[len(ids)-1] != approvedID {
			return errors.New("上传版本已变化，请重新确认")
		}
		if err := checkTakeoverRefs(tx, p.Key, ids); err != nil {
			return err
		}
		if err := tx.Exec(`INSERT INTO ai_plugin_upload_archives(id, plugin_key, version_json, archived_at)
   SELECT v.id, v.plugin_key, row_to_json(v), CURRENT_TIMESTAMP
   FROM ai_plugin_versions v WHERE v.plugin_key = ?`, p.Key).Error; err != nil {
			return err
		}
		if err := tx.Where("plugin_key = ?", p.Key).Delete(&model.AIPluginVersion{}).Error; err != nil {
			return err
		}
		if err := tx.Model(&p).Updates(map[string]any{"source": model.PluginSourceBuiltin, "name": name, "updated_at": time.Now()}).Error; err != nil {
			return err
		}
		return tx.Create(v).Error
	})
}

// 配置和任务通过 JSON 引用版本，没有外键锁。仅在显式维护时短暂阻止写入，遇到其他写事务立即退出。
func checkTakeoverRefs(tx *gorm.DB, key string, ids []uint64) error {
	if err := tx.Exec("LOCK TABLE ai_models, ai_config_revisions, generation_tasks IN SHARE MODE NOWAIT").Error; err != nil {
		return fmt.Errorf("无法锁定模型和任务，请在维护窗口重试: %w", err)
	}
	refs, err := countPluginRefs(tx, key, ids)
	if err != nil {
		return err
	}
	if refs.InUse() {
		return fmt.Errorf("%w: 仍有 %d 个模型和 %d 个未结束任务引用上传插件", ErrInUse, len(refs.Models), refs.ActiveTasks)
	}
	return nil
}
