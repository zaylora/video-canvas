// Package productplugin 定义实例上传的画布插件包协议。
package productplugin

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	jsonv2 "encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/dop251/goja"

	"video-canvas/internal/provider/pluginmeta"
)

// MaxArchive 限制上传的 ZIP 大小。
const MaxArchive = 10 << 20

var entryLimits = map[string]uint64{"manifest.json": 32 << 10, "ui/panel.json": 64 << 10, "dist/main.js": 2 << 20}
var pluginID = regexp.MustCompile(`^[a-z][a-z0-9-]{0,31}(\.[a-z][a-z0-9-]{0,31}){1,2}$`)
var identifier = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$`)
var hostConstraint = regexp.MustCompile(`^(>=|<=|>|<|=)?(v?[0-9][^ ]*)$`)

// Manifest 声明插件身份、宿主兼容性和权限。
type Manifest struct {
	SchemaVersion int            `json:"schemaVersion"`
	PluginID      string         `json:"pluginId"`
	Version       string         `json:"version"`
	Title         string         `json:"title"`
	Author        Author         `json:"author,omitzero"`
	HostRange     string         `json:"hostRange"`
	SDKVersion    int            `json:"sdkVersion"`
	Entry         string         `json:"entry"`
	UI            string         `json:"ui"`
	Contributions []Contribution `json:"contributions"`
	Permissions   []string       `json:"permissions"`
}

// MediaNodeType 是首阶段允许插件贡献的媒体节点类型。
type MediaNodeType string

const (
	// MediaNodeImage 表示图片节点。
	MediaNodeImage MediaNodeType = "image"
	// MediaNodeVideo 表示视频节点。
	MediaNodeVideo MediaNodeType = "video"
)

// Contribution 声明媒体节点工具条中的一个动作。
type Contribution struct {
	Surface   string   `json:"surface"`
	NodeTypes []string `json:"nodeTypes"`
	ActionID  string   `json:"actionId"`
	Label     string   `json:"label"`
	Icon      string   `json:"icon,omitempty"`
	Panel     string   `json:"panel"`
}

// Panel 声明动作界面中的宿主控件。
type Panel struct {
	ID        string    `json:"id"`
	ActionID  string    `json:"actionId"`
	Layout    string    `json:"layout,omitempty"`
	Selection bool      `json:"selection,omitempty"`
	Controls  []Control `json:"controls"`
}

// Control 定义面板里的按钮或选择器。
type Control struct {
	Type    string   `json:"type"`
	Event   string   `json:"event"`
	Label   string   `json:"label"`
	Icon    string   `json:"icon,omitempty"`
	Options []string `json:"options,omitempty"`
	Default string   `json:"default,omitempty"`
	Primary bool     `json:"primary,omitempty"`
}

// Package 是已通过预检的脚本、面板和清单。
type Package struct {
	Manifest Manifest `json:"manifest"`
	Panel    Panel    `json:"panel"`
	Script   string   `json:"script"`
	Digest   string   `json:"digest"`
}

// Read 验证归档、协议和兼容性，只读取白名单条目，不解压到文件系统，也不运行插件。
func Read(raw []byte, hostVersion string) (Package, error) {
	if len(raw) > MaxArchive {
		return Package{}, errors.New("安装包超过 10 MiB")
	}
	files, err := readFiles(raw)
	if err != nil {
		return Package{}, err
	}
	var pkg Package
	if err := jsonv2.Unmarshal(files["manifest.json"], &pkg.Manifest, jsonv2.RejectUnknownMembers(true)); err != nil {
		return Package{}, errors.New("manifest.json 格式无效")
	}
	if err := pkg.Manifest.Validate(hostVersion); err != nil {
		return Package{}, err
	}
	if err := decode(files["ui/panel.json"], &pkg.Panel); err != nil {
		return Package{}, errors.New("ui/panel.json 格式无效")
	}
	if err := validatePanel(pkg.Panel, pkg.Manifest); err != nil {
		return Package{}, err
	}
	pkg.Script = string(files["dist/main.js"])
	if strings.TrimSpace(pkg.Script) == "" {
		return Package{}, errors.New("插件入口为空")
	}
	if _, err := goja.Compile("dist/main.js", pkg.Script, true); err != nil {
		return Package{}, errors.New("dist/main.js 必须是有效的经典脚本")
	}
	digest := sha256.Sum256(raw)
	pkg.Digest = hex.EncodeToString(digest[:])
	return pkg, nil
}

func readFiles(raw []byte) (map[string][]byte, error) {
	reader, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil || len(reader.File) != len(entryLimits) {
		return nil, errors.New("ZIP 必须恰好包含 manifest.json、dist/main.js 和 ui/panel.json")
	}
	files := make(map[string][]byte, len(entryLimits))
	for _, file := range reader.File {
		limit, allowed := entryLimits[file.Name]
		if !allowed || files[file.Name] != nil || !file.Mode().IsRegular() || file.Flags&1 != 0 {
			return nil, errors.New("ZIP 含有未知、重复、加密或非普通文件")
		}
		raw, err := readEntry(file, limit)
		if err != nil {
			return nil, err
		}
		files[file.Name] = raw
	}
	return files, nil
}

func readEntry(file *zip.File, limit uint64) ([]byte, error) {
	if file.UncompressedSize64 > limit {
		return nil, fmt.Errorf("%s 超出解压大小限制", file.Name)
	}
	reader, err := file.Open()
	if err != nil {
		return nil, fmt.Errorf("%s 无法读取", file.Name)
	}
	defer reader.Close()
	raw, err := io.ReadAll(io.LimitReader(reader, int64(limit)+1))
	if err != nil || uint64(len(raw)) > limit || len(raw) == 0 || !utf8.Valid(raw) {
		return nil, fmt.Errorf("%s 损坏、为空或不是 UTF-8", file.Name)
	}
	return raw, nil
}

func decode(raw []byte, target any) error {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return err
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return errors.New("JSON 包含额外内容")
	}
	return nil
}

// Validate 确认清单可用于当前宿主版本。
func (m Manifest) Validate(hostVersion string) error {
	if m.SchemaVersion != m.SDKVersion || (m.SDKVersion != 1 && m.SDKVersion != 2) || m.Entry != "dist/main.js" || m.UI != "ui/panel.json" {
		return errors.New("清单版本、SDK 版本或入口不受支持")
	}
	if !pluginID.MatchString(m.PluginID) || !validVersion(m.Version) || !validLabel(m.Title) {
		return errors.New("插件 ID、版本或名称无效")
	}
	if m.Author != (Author{}) && !m.Author.valid() {
		return errors.New("作者声明无效")
	}
	if !compatible(hostVersion, m.HostRange) {
		return errors.New("插件与当前连镜版本不兼容，或版本范围格式无效")
	}
	if len(m.Contributions) != 1 || !validContribution(m.Contributions[0]) {
		return errors.New("SDK 要求一个图片或视频节点工具条动作")
	}
	kind := m.Contributions[0].NodeTypes[0]
	if (kind == "video") != (m.SDKVersion == 2) {
		return errors.New("图片使用 SDK v1，视频使用 SDK v2")
	}
	return validatePermissions(kind, m.Permissions)
}

func validContribution(c Contribution) bool {
	return c.Surface == "canvas.nodeToolbar" && len(c.NodeTypes) == 1 &&
		(c.NodeTypes[0] == string(MediaNodeImage) || c.NodeTypes[0] == string(MediaNodeVideo)) &&
		identifier.MatchString(c.ActionID) && identifier.MatchString(c.Panel) && validLabel(c.Label) && validIcon(c.Icon)
}

// validIcon 只接受宿主画布提供的图标名，空值兼容旧安装包。
func validIcon(icon string) bool {
	switch icon {
	case "", "crop", "puzzle", "scissors", "proportions", "rotate-cw", "rotate-ccw", "flip-horizontal", "flip-vertical", "lightbulb":
		return true
	default:
		return false
	}
}

func validLabel(value string) bool {
	return strings.TrimSpace(value) != "" && utf8.RuneCountInString(value) <= 80
}

func validVersion(value string) bool {
	return len(value) <= 64 && pluginmeta.IsValidVersion(value)
}

func compatible(host, versionRange string) bool {
	host = strings.TrimPrefix(host, "v")
	terms := strings.Fields(versionRange)
	if len(versionRange) > 256 || len(terms) == 0 || len(terms) > 4 {
		return false
	}
	for _, term := range terms {
		if !matchesConstraint(host, term) {
			return false
		}
	}
	return true
}

func matchesConstraint(host, term string) bool {
	match := hostConstraint.FindStringSubmatch(term)
	if match == nil || !validVersion(strings.TrimPrefix(match[2], "v")) {
		return false
	}
	// go run 构建没有发行版号，仍须匹配 SDK。发布构建始终校验版本范围。
	if host == "dev" {
		return true
	}
	if !validVersion(host) {
		return false
	}
	compared := pluginmeta.CompareVersions(host, strings.TrimPrefix(match[2], "v"))
	switch match[1] {
	case ">=":
		return compared >= 0
	case "<=":
		return compared <= 0
	case ">":
		return compared > 0
	case "<":
		return compared < 0
	default:
		return compared == 0
	}
}

func validatePermissions(nodeType string, permissions []string) error {
	seen := make(map[string]bool)
	for _, permission := range permissions {
		switch permission {
		case "canvas.image.read":
			if nodeType != "image" {
				return errors.New("视频工具不可申请图片读取权限")
			}
		case "canvas.asset.create", "canvas.node.create",
			"canvas.node.replace", "canvas.node.update", "canvas.history.commit":
		case "canvas.selection.read", "canvas.video.read", "canvas.video.metadata",
			"canvas.video.frame", "canvas.video.thumbnails", "canvas.video.trim":
			if nodeType != "video" {
				return errors.New("图片工具不可申请视频权限")
			}
		default:
			return errors.New("清单包含不支持的权限")
		}
		if seen[permission] {
			return errors.New("清单包含重复权限")
		}
		seen[permission] = true
	}
	if nodeType == string(MediaNodeImage) && !seen["canvas.image.read"] {
		return errors.New("图片工具必须声明读取当前图片的权限")
	}
	if nodeType == string(MediaNodeVideo) && !seen["canvas.video.read"] {
		return errors.New("视频工具必须声明读取当前视频的权限")
	}
	return nil
}

func validatePanel(p Panel, m Manifest) error {
	if p.Layout != "" && p.Layout != "toolbar" && p.Layout != "dialog" && p.Layout != "custom" {
		return errors.New("插件面板布局不受支持")
	}
	c := m.Contributions[0]
	if m.SDKVersion == 2 && p.Selection {
		return errors.New("视频面板不支持图片选框")
	}
	if m.SDKVersion == 2 && p.Layout != "custom" && !slices.Contains(m.Permissions, "canvas.video.metadata") {
		return errors.New("视频工具栏与标准弹窗需要视频元数据权限")
	}
	if p.Layout == "custom" {
		if p.ID != c.Panel || p.ActionID != c.ActionID || p.Selection || len(p.Controls) != 0 {
			return errors.New("自定义面板由插件渲染，不可同时声明宿主控件")
		}
		return nil
	}
	if p.ID != c.Panel || p.ActionID != c.ActionID || len(p.Controls) == 0 || len(p.Controls) > 10 {
		return errors.New("面板必须绑定清单动作，并声明 1 至 10 个控件")
	}
	events := make(map[string]bool)
	for _, control := range p.Controls {
		if !validControl(control) || events[control.Event] {
			return errors.New("面板控件无效或事件重复")
		}
		events[control.Event] = true
	}
	return nil
}

func validControl(c Control) bool {
	if !identifier.MatchString(c.Event) || !validLabel(c.Label) || !validIcon(c.Icon) {
		return false
	}
	switch c.Type {
	case "button":
		return len(c.Options) == 0 && c.Default == ""
	case "select":
		return len(c.Options) > 0 && len(c.Options) <= 12 && !c.Primary &&
			slices.Contains(c.Options, c.Default) && !slices.ContainsFunc(c.Options, func(option string) bool {
			return !validLabel(option)
		})
	default:
		return false
	}
}
