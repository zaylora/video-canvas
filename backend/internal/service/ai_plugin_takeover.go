package service

import (
	"context"
	"fmt"
	"strconv"
	"strings"

	"video-canvas/internal/model"
)

// builtinTakeoverRepo 只供启动流程调用，后台上传和普通登记都不能触发接管。
type builtinTakeoverRepo interface {
	TakeOverUploadedPlugin(context.Context, uint64, string, *model.AIPluginVersion) error
}

func (s *AIPluginService) takeOverBuiltin(ctx context.Context, reg *BuiltinRegistration, name, approval string, v *model.AIPluginVersion) (*BuiltinRegistration, error) {
	key, raw, ok := strings.Cut(approval, "@")
	id, err := strconv.ParseUint(raw, 10, 64)
	if !ok || key != reg.Key || err != nil || id == 0 {
		return nil, fmt.Errorf("内置插件 %s@%s 无法登记：key 已被上传的插件占用，请核对全部上传版本与引用。维护时可用 APP_SERVER_PLUGIN_TAKEOVER=%s@最新上传版本ID 确认归档接管", reg.Key, reg.Version, reg.Key)
	}
	repo, ok := s.repo.(builtinTakeoverRepo)
	if !ok {
		return nil, fmt.Errorf("当前存储不支持接管插件 %s", reg.Key)
	}
	if err := repo.TakeOverUploadedPlugin(ctx, id, name, v); err != nil {
		return nil, fmt.Errorf("内置插件 %s 接管失败: %w", reg.Key, err)
	}
	aiAudit(ctx, s.audit, 0, model.AuditPluginUpload, model.AuditTargetPluginVer, reg.Key,
		map[string]any{"version": reg.Version, "sha256": v.SHA256, "source": model.PluginSourceBuiltin, "archived_through_id": id})
	reg.Registered = true
	return reg, nil
}
