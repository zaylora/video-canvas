package service

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/google/uuid"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/productplugin"
	"video-canvas/internal/repository"
)

// ProductPluginRepo 定义实例插件读写所需的存储。
type ProductPluginRepo interface {
	// SaveUpload 写入管理员本次预检。
	SaveUpload(context.Context, model.ProductPluginUpload, time.Time) error
	// FindUpload 查管理员仍有效的预检。
	FindUpload(context.Context, uint64, string, time.Time) (model.ProductPluginUpload, error)
	// List 列出当前实例安装的插件。
	List(context.Context) ([]model.ProductPlugin, error)
	// Find 查实例插件的活动指针。
	Find(context.Context, string) (model.ProductPlugin, error)
	// Versions 列出插件已批准版本。
	Versions(context.Context, string) ([]model.ProductPluginVersion, error)
	// AppEntries 查询活动版本和当前账号的选择。
	AppEntries(context.Context, uint64, string) ([]repository.AppEntry, error)
	// SelectApp 修改当前账号的选择。
	SelectApp(context.Context, model.PersonalApp, uint64, bool) error
	// AppVersions 返回上架修订的版本元数据。
	AppVersions(context.Context, string, uint64) ([]model.ProductPluginVersion, error)
	// FindVersion 查询指定版本。启动画布会话时必须传入账号。
	FindVersion(context.Context, string, string, *uint64) (model.ProductPluginVersion, error)
}

// ProductPluginMutation 是一组需要在同一事务内执行的状态变化。
type ProductPluginMutation struct {
	State   model.ProductPlugin
	Version *model.ProductPluginVersion
	Upload  *model.ProductPluginUpload
	Audit   model.AdminAuditLog
}

// ProductPluginService 管理插件包和版本生命周期。
type ProductPluginService struct {
	repo  ProductPluginRepo
	write func(context.Context, ProductPluginMutation) error
	host  string
}

// ProductPluginView 汇总安装状态和已批准版本。
type ProductPluginView struct {
	model.ProductPlugin
	Versions []model.ProductPluginVersion `json:"versions"`
}

// ProductPluginPreflight 是上传后待管理员确认的信息。
type ProductPluginPreflight struct {
	SupportsPersonal bool                  `json:"supportsPersonal"`
	Package          productplugin.Package `json:"package"`
	UploadID         string                `json:"uploadId"`
	ExpiresAt        time.Time             `json:"expiresAt"`
	ExpectedRevision uint64                `json:"expectedRevision"`
	AddedPermissions []string              `json:"addedPermissions"`
}

// ProductPluginInstall 绑定本次确认的包、权限和修订。
type ProductPluginInstall struct {
	Personal            *bool    `json:"personal,omitempty"`
	UploadID            string   `json:"uploadId" binding:"required,uuid"`
	Digest              string   `json:"digest" binding:"required,len=64"`
	AcceptedPermissions []string `json:"acceptedPermissions" binding:"required,max=11"`
	ExpectedRevision    *uint64  `json:"expectedRevision" binding:"required"`
}

// ProductPluginOperation 携带切换版本所需的预期修订。
type ProductPluginOperation struct {
	Version  string  `json:"version" binding:"max=64"`
	Revision *uint64 `json:"expectedRevision" binding:"required"`
}

// NewProductPluginService 创建实例插件安装服务。
func NewProductPluginService(repo ProductPluginRepo, write func(context.Context, ProductPluginMutation) error, host string) *ProductPluginService {
	return &ProductPluginService{repo: repo, write: write, host: host}
}

// Preflight 只校验安装包，并绑定管理员与当前安装修订，避免确认时批准别的内容。
func (s *ProductPluginService) Preflight(ctx context.Context, actor uint64, raw []byte) (ProductPluginPreflight, error) {
	// 1. 先核对归档与协议，再查询实例当前状态。
	pkg, err := s.read(raw)
	if err != nil {
		return ProductPluginPreflight{}, err
	}
	state, err := s.state(ctx, pkg.Manifest.PluginID)
	if err != nil {
		return ProductPluginPreflight{}, err
	}
	added, err := s.permissionDiff(ctx, state, pkg.Manifest.Permissions)
	if err != nil {
		return ProductPluginPreflight{}, err
	}

	// 2. 每个管理员仅保留最新的一次预检。
	now := time.Now()
	draft := model.ProductPluginUpload{
		ActorID: actor, Token: uuid.NewString(), Revision: state.Revision,
		ExpiresAt: now.Add(15 * time.Minute), Archive: raw,
	}
	if err := s.repo.SaveUpload(ctx, draft, now); err != nil {
		return ProductPluginPreflight{}, err
	}
	return ProductPluginPreflight{
		Package: pkg, UploadID: draft.Token, ExpiresAt: draft.ExpiresAt, ExpectedRevision: state.Revision,
		AddedPermissions: added, SupportsPersonal: state.Active == "",
	}, nil
}

// Install 消费预检并原子切换活动版本。任一步失败都保留现有版本。
func (s *ProductPluginService) Install(ctx context.Context, actor uint64, req ProductPluginInstall) (model.ProductPlugin, error) {
	// 1. 用数据库中的原始包重验内容、权限确认与活动修订。
	draft, err := s.repo.FindUpload(ctx, actor, req.UploadID, time.Now())
	if err != nil {
		return model.ProductPlugin{}, productPluginConflict(err)
	}
	pkg, err := s.read(draft.Archive)
	if err != nil {
		return model.ProductPlugin{}, err
	}
	if pkg.Digest != req.Digest || req.ExpectedRevision == nil || draft.Revision != *req.ExpectedRevision ||
		!slices.Equal(sortedStrings(pkg.Manifest.Permissions), sortedStrings(req.AcceptedPermissions)) {
		return model.ProductPlugin{}, errcode.ErrProductPluginConflict
	}
	state, err := s.state(ctx, pkg.Manifest.PluginID)
	if err != nil {
		return state, err
	}
	if state.Revision != draft.Revision {
		return state, errcode.ErrProductPluginConflict
	}

	// 2. 同一版本号必须始终对应同一份内容。
	record, err := s.newVersion(ctx, pkg, draft.Archive)
	if err != nil {
		return state, err
	}
	// 分发方式仅在首次安装或卸载后的重新安装时选择，升级不能扩大分发范围。
	if state.Active == "" {
		state.Personal = req.Personal != nil && *req.Personal
	} else if req.Personal != nil && state.Personal != *req.Personal {
		return state, errcode.ErrProductPluginConflict
	}
	previous := state.Active
	state.Active, state.Enabled, state.Revision = pkg.Manifest.Version, true, state.Revision+1
	return state, productPluginConflict(s.write(ctx, ProductPluginMutation{
		State: state, Version: record, Upload: &draft,
		Audit: productPluginAudit(actor, "install", previous, state),
	}))
}

// Operate 管理已确认版本的启停、回滚和卸载，使用修订防止覆盖其他管理员的操作。
func (s *ProductPluginService) Operate(ctx context.Context, actor uint64, id, operation string, req ProductPluginOperation) (model.ProductPlugin, error) {
	// 1. 核对插件已安装，且当前状态与页面一致。
	state, err := s.state(ctx, id)
	if err != nil {
		return state, err
	}
	if state.Active == "" {
		return state, errcode.ErrProductPluginNotFound
	}
	if req.Revision == nil || *req.Revision != state.Revision {
		return state, errcode.ErrProductPluginConflict
	}

	// 2. 只有已批准、可读取且兼容的版本可以启用。
	next, err := s.operationState(ctx, state, operation, req.Version)
	if err != nil {
		return state, err
	}
	next.Revision++
	return next, productPluginConflict(s.write(ctx, ProductPluginMutation{
		State: next, Audit: productPluginAudit(actor, operation, state.Active, next),
	}))
}

// List 返回后台所需的版本和当前状态，不读取归档内容。
func (s *ProductPluginService) List(ctx context.Context) ([]ProductPluginView, error) {
	// 1. 只显示仍在实例中登记的插件。
	records, err := s.repo.List(ctx)
	if err != nil {
		return nil, err
	}
	// 2. 此处只取清单，不把安装包载入列表。
	out := make([]ProductPluginView, 0, len(records))
	for _, record := range records {
		versions, err := s.repo.Versions(ctx, record.PluginID)
		if err != nil {
			return nil, err
		}
		out = append(out, ProductPluginView{record, versions})
	}
	return out, nil
}

// ProductPluginContribution 是普通画布可见的已启用入口。
type ProductPluginContribution struct {
	Manifest productplugin.Manifest `json:"manifest"`
	Digest   string                 `json:"digest"`
	Revision uint64                 `json:"revision"`
}

// Bundle 只返回当前启用的包，并复查归档摘要和宿主兼容性。
func (s *ProductPluginService) Bundle(ctx context.Context, user uint64, id, version string) (productplugin.Package, error) {
	// 1. 必须从同一数据库查询确认版本仍处于活动状态。
	if user == 0 {
		return productplugin.Package{}, errcode.ErrUnauthorized
	}
	return s.versionPackage(ctx, id, version, &user)
}

// read 将预检错误转换成可给管理员查看的固定原因。
func (s *ProductPluginService) read(raw []byte) (productplugin.Package, error) {
	if len(raw) > productplugin.MaxArchive {
		return productplugin.Package{}, errcode.ErrProductPluginTooLarge
	}
	pkg, err := productplugin.Read(raw, s.host)
	if err != nil {
		return pkg, errcode.ErrProductPluginInvalid.WithMsg(err.Error())
	}
	return pkg, nil
}

// state 把还未安装的插件作为修订 0 处理。
func (s *ProductPluginService) state(ctx context.Context, id string) (model.ProductPlugin, error) {
	state, err := s.repo.Find(ctx, id)
	if errors.Is(err, repository.ErrNotFound) {
		return model.ProductPlugin{PluginID: id}, nil
	}
	return state, err
}

// permissionDiff 将新版本权限与当前批准的版本做比较。
func (s *ProductPluginService) permissionDiff(ctx context.Context, state model.ProductPlugin, permissions []string) ([]string, error) {
	added := slices.Clone(permissions)
	if state.Active == "" {
		return added, nil
	}
	rows, err := s.repo.Versions(ctx, state.PluginID)
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		var current productplugin.Manifest
		if row.Version == state.Active && json.Unmarshal(row.Manifest, &current) == nil {
			return slices.DeleteFunc(added, func(p string) bool { return slices.Contains(current.Permissions, p) }), nil
		}
	}
	return added, nil
}

// newVersion 保留已存在的相同内容，拒绝覆盖同版本号的另一个包。
func (s *ProductPluginService) newVersion(ctx context.Context, pkg productplugin.Package, archive []byte) (*model.ProductPluginVersion, error) {
	m := pkg.Manifest
	row, err := s.repo.FindVersion(ctx, m.PluginID, m.Version, nil)
	if err == nil {
		if row.Digest != pkg.Digest {
			return nil, errcode.ErrProductPluginConflict
		}
		return nil, nil
	}
	if !errors.Is(err, repository.ErrNotFound) {
		return nil, err
	}
	metadata, err := json.Marshal(m)
	if err != nil {
		return nil, err
	}
	return &model.ProductPluginVersion{
		PluginID: m.PluginID, Version: m.Version, Digest: pkg.Digest, Manifest: metadata, Archive: archive,
	}, nil
}

// versionPackage 复查磁盘或数据库读回的包，避免损坏的包进入运行环境。
func (s *ProductPluginService) versionPackage(ctx context.Context, id, version string, user *uint64) (productplugin.Package, error) {
	record, err := s.repo.FindVersion(ctx, id, version, user)
	if errors.Is(err, repository.ErrNotFound) {
		return productplugin.Package{}, errcode.ErrProductPluginNotFound
	}
	if err != nil {
		return productplugin.Package{}, err
	}
	pkg, err := s.read(record.Archive)
	if err != nil || pkg.Digest != record.Digest || pkg.Manifest.PluginID != id || pkg.Manifest.Version != version {
		return productplugin.Package{}, errcode.ErrProductPluginNotFound
	}
	return pkg, nil
}

// operationState 根据管理操作选择活动版本和启用状态。
func (s *ProductPluginService) operationState(ctx context.Context, state model.ProductPlugin, operation, version string) (model.ProductPlugin, error) {
	switch operation {
	case "enable":
		version = state.Active
	case "rollback":
		if version == "" {
			return state, errcode.ErrProductPluginNotFound
		}
	case "disable":
		state.Enabled = false
		return state, nil
	case "uninstall":
		state.Active, state.Enabled = "", false
		return state, nil
	default:
		return state, errcode.ErrProductPluginNotFound
	}
	if _, err := s.versionPackage(ctx, state.PluginID, version, nil); err != nil {
		return state, err
	}
	state.Active, state.Enabled = version, true
	return state, nil
}

// sortedStrings 对权限副本排序，比较权限集合时不受书写顺序影响。
func sortedStrings(values []string) []string {
	out := slices.Clone(values)
	slices.Sort(out)
	return out
}

// productPluginConflict 将并发更新和已消费的令牌统一映射为可重试的冲突。
func productPluginConflict(err error) error {
	if errors.Is(err, repository.ErrRevisionConflict) || errors.Is(err, repository.ErrDuplicate) || errors.Is(err, repository.ErrNotFound) {
		return errcode.ErrProductPluginConflict
	}
	return err
}

// productPluginAudit 记录操作者及前后版本，不记录脚本和预检令牌。
func productPluginAudit(actor uint64, action, prior string, state model.ProductPlugin) model.AdminAuditLog {
	detail, _ := json.Marshal(map[string]any{"pluginId": state.PluginID, "previous": prior, "personal": state.Personal, "active": state.Active, "enabled": state.Enabled, "revision": state.Revision})
	return model.AdminAuditLog{ActorID: actor, Action: "product_plugin." + action, TargetType: "product_plugin", DetailJSON: detail}
}
