package service

import (
	"context"
	"encoding/json"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/productplugin"
)

// AppChoice 确认当前活动版本的目标状态，账号只从登录态取得。
type AppChoice struct {
	Added    *bool  `json:"added" binding:"required"`
	Digest   string `json:"digest" binding:"required,len=64"`
	Revision uint64 `json:"revision" binding:"required"`
}

// AppListing 返回有效的活动版本及当前账号的选择。统一提供的插件不建立个人记录。
type AppListing struct {
	ProductPluginContribution
	Kind     string `json:"kind"`
	Personal bool   `json:"personal"`
	Added    bool   `json:"added"`
}

// AppVersion 是供用户核对的版本信息，不包含清单和可执行内容。
type AppVersion struct {
	Version string `json:"version"`
	Digest  string `json:"digest"`
	Active  bool   `json:"active"`
}

// Apps 只列出已启用、清单与活动指针匹配且兼容的工具。
func (s *ProductPluginService) Apps(ctx context.Context, user uint64, id string) ([]AppListing, error) {
	if user == 0 {
		return nil, errcode.ErrUnauthorized
	}
	rows, err := s.repo.AppEntries(ctx, user, id)
	if err != nil {
		return nil, err
	}
	out := make([]AppListing, 0, len(rows))
	for _, row := range rows {
		var manifest productplugin.Manifest
		if json.Unmarshal(row.Manifest, &manifest) != nil || manifest.PluginID != row.PluginID || manifest.Version != row.Version || manifest.Validate(s.host) != nil {
			continue
		}
		out = append(out, AppListing{
			ProductPluginContribution: ProductPluginContribution{manifest, row.Digest, row.Revision},
			Kind:                      "tool", Personal: row.Personal, Added: row.Added,
		})
	}
	return out, nil
}

// SelectApp 只允许确认管理员明确开放的个人安装项。
func (s *ProductPluginService) SelectApp(ctx context.Context, user uint64, id string, req AppChoice) error {
	if req.Added == nil || id == "" {
		return errcode.ErrInvalidParams
	}
	entries, err := s.Apps(ctx, user, id)
	if err != nil {
		return err
	}
	if len(entries) != 1 || !entries[0].Personal || entries[0].Revision != req.Revision || entries[0].Digest != req.Digest {
		return errcode.ErrProductPluginConflict
	}
	app := model.PersonalApp{UserID: user, PluginID: id, Digest: req.Digest}
	return productPluginConflict(s.repo.SelectApp(ctx, app, req.Revision, *req.Added))
}

// Contributions 保留实例统一分发的入口，个人工具须确认当前摘要。
func (s *ProductPluginService) Contributions(ctx context.Context, user uint64) ([]ProductPluginContribution, error) {
	apps, err := s.Apps(ctx, user, "")
	if err != nil {
		return nil, err
	}
	out := make([]ProductPluginContribution, 0, len(apps))
	for _, app := range apps {
		if !app.Personal || app.Added {
			out = append(out, app.ProductPluginContribution)
		}
	}
	return out, nil
}

// AppVersions 提供上架工具的只读版本列表，停用和卸载后不可查询。
func (s *ProductPluginService) AppVersions(ctx context.Context, user uint64, id string) ([]AppVersion, error) {
	entries, err := s.Apps(ctx, user, id)
	if err != nil {
		return nil, err
	}
	if id == "" || len(entries) != 1 {
		return nil, errcode.ErrProductPluginNotFound
	}
	app := entries[0]
	rows, err := s.repo.AppVersions(ctx, id, app.Revision)
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, errcode.ErrProductPluginNotFound
	}
	out := make([]AppVersion, 0, len(rows))
	for _, row := range rows {
		out = append(out, AppVersion{Version: row.Version, Digest: row.Digest, Active: row.Version == app.Manifest.Version && row.Digest == app.Digest})
	}
	return out, nil
}
