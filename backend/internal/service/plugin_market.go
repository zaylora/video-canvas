package service

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/outbound"
	"video-canvas/internal/productplugin"
)

// MarketRepository 封装实例凭据和提示记录。
type MarketRepository interface {
	MarketIdentity(context.Context, model.MarketIdentity) (model.MarketIdentity, error)
	SaveMarketAccount(context.Context, string) error
	MarketPrompt(context.Context, uint64) (bool, error)
	SeenMarket(context.Context, uint64) error
}

// PluginMarket 将受信任的商城源与本地安装服务关联。
type PluginMarket struct {
	repo          MarketRepository
	plugins       *ProductPluginService
	base, website string
	cipher        *aiSecretCipher
}

// MarketListing 列出审核通过的版本信息，不携带脚本。
type MarketListing struct {
	ID          string   `json:"id"`
	Version     string   `json:"version"`
	Title       string   `json:"title"`
	Node        string   `json:"node"`
	Author      string   `json:"author"`
	Digest      string   `json:"digest"`
	Cents       int      `json:"cents"`
	Permissions []string `json:"permissions"`
}

// MarketCatalog 保存公开目录。
type MarketCatalog struct {
	Items []MarketListing `json:"items"`
}

// MarketConnection 仅返回公开的实例标识与短期授权地址。
type MarketConnection struct {
	Instance string `json:"instance"`
	Account  string `json:"account"`
	Bound    bool   `json:"bound"`
	URL      string `json:"url,omitempty"`
}

// MarketRelease 锁定管理员选择的版本与内容摘要。
type MarketRelease struct {
	ID      string `json:"id" binding:"required,max=98"`
	Version string `json:"version" binding:"required,max=32"`
	Digest  string `json:"digest" binding:"required,len=64,hexadecimal"`
}

// NewPluginMarket 创建仅访问配置源的客户端。
func NewPluginMarket(repo MarketRepository, plugins *ProductPluginService, base, website, key string) *PluginMarket {
	return &PluginMarket{repo: repo, plugins: plugins, base: marketOrigin(base), website: marketOrigin(website), cipher: newAISecretCipher(key)}
}
func marketOrigin(raw string) string {
	u, err := url.Parse(strings.TrimRight(raw, "/"))
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Path != "" {
		return ""
	}
	if u.Scheme == "https" {
		return u.String()
	}
	if u.Scheme == "http" {
		switch u.Hostname() {
		case "localhost", "127.0.0.1", "::1", "host.docker.internal":
			return u.String()
		}
	}
	return ""
}
func (m *PluginMarket) request(ctx context.Context, path, key string, limit int64) ([]byte, error) {
	if m.base == "" {
		return nil, errcode.ErrProductPluginNotFound
	}
	method := http.MethodGet
	if key != "" {
		method = http.MethodPost
	}
	req, err := http.NewRequestWithContext(ctx, method, m.base+"/market/v1/"+path, nil)
	if err != nil {
		return nil, errcode.ErrProductPluginInvalid
	}
	if key != "" {
		req.Header.Set("X-Instance-Key", key)
	}
	client := outbound.Client("plugin.market", &http.Client{Timeout: 30 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }})
	res, err := client.Do(req)
	if err != nil {
		return nil, errcode.ErrProductPluginNotFound
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusOK:
	case http.StatusConflict:
		return nil, errcode.ErrProductPluginConflict
	case http.StatusForbidden:
		return nil, errcode.ErrForbidden
	default:
		return nil, errcode.ErrProductPluginNotFound
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil {
		return nil, errcode.ErrProductPluginNotFound
	}
	if int64(len(data)) > limit {
		return nil, errcode.ErrProductPluginTooLarge
	}
	return data, nil
}

// Catalog 读取商城公开的已发布版本。
func (m *PluginMarket) Catalog(ctx context.Context) (MarketCatalog, error) {
	var out MarketCatalog
	data, err := m.request(ctx, "catalog", "", 2<<20)
	if err != nil {
		return out, err
	}
	if json.Unmarshal(data, &out) != nil || out.Items == nil {
		return MarketCatalog{}, errcode.ErrProductPluginInvalid
	}
	return out, nil
}

// Prepare 仅允许固定商城源回传的同一版本进入原有安装流程。
func (m *PluginMarket) Prepare(ctx context.Context, actor uint64, in MarketRelease) (ProductPluginPreflight, error) {
	query := url.Values{"id": {in.ID}, "version": {in.Version}, "digest": {in.Digest}}
	raw, err := m.request(ctx, "deliveries?"+query.Encode(), "", productplugin.MaxArchive)
	if err != nil {
		return ProductPluginPreflight{}, err
	}
	pkg, err := m.plugins.read(raw)
	if err != nil {
		return ProductPluginPreflight{}, err
	}
	if pkg.Manifest.PluginID != in.ID || pkg.Manifest.Version != in.Version || pkg.Digest != in.Digest {
		return ProductPluginPreflight{}, errcode.ErrProductPluginConflict
	}
	return m.plugins.Preflight(ctx, actor, raw)
}

// Prompt 读取或记录当前管理员的首次连接提示。
func (m *PluginMarket) Prompt(ctx context.Context, actor uint64, seen bool) (bool, error) {
	if seen {
		return false, m.repo.SeenMarket(ctx, actor)
	}
	return m.repo.MarketPrompt(ctx, actor)
}
func (m *PluginMarket) identity(ctx context.Context) (model.MarketIdentity, string, error) {
	const name = "market.instance"
	var row model.MarketIdentity
	if m.cipher == nil || m.base == "" || m.website == "" {
		return row, "", errcode.ErrProductPluginNotFound
	}
	enc, nonce, err := m.cipher.seal(name, rand.Text()+rand.Text())
	if err != nil {
		return row, "", err
	}
	row, err = m.repo.MarketIdentity(ctx, model.MarketIdentity{ID: 1, Secret: enc, Nonce: nonce, Origin: m.base})
	if err != nil {
		return row, "", err
	}
	if row.Origin != m.base {
		return row, "", errcode.ErrProductPluginConflict
	}
	key, err := m.cipher.open(name, row.Secret, row.Nonce)
	return row, key, err
}

// Connection 只把一次性网页链接传给当前超管，实例凭据只在后端发送。
func (m *PluginMarket) Connection(ctx context.Context, start bool) (MarketConnection, error) {
	var out MarketConnection
	row, key, err := m.identity(ctx)
	if err != nil {
		return out, err
	}
	action := "status"
	if start {
		if row.AccountMask != "" {
			return out, errcode.ErrProductPluginConflict
		}
		action = "start"
	}
	raw, err := m.request(ctx, "link/"+action, key, 4096)
	if err != nil {
		return out, err
	}
	var state struct {
		Instance, Account, Ticket string
		Bound                     bool
	}
	if json.Unmarshal(raw, &state) != nil || state.Instance == "" {
		return out, errcode.ErrProductPluginInvalid
	}
	out = MarketConnection{Instance: state.Instance, Bound: state.Bound, Account: state.Account}
	if start {
		if state.Ticket == "" {
			return out, errcode.ErrProductPluginInvalid
		}
		out.URL = m.website + "/connect#" + url.QueryEscape(state.Ticket)
	} else if state.Bound {
		if state.Account == "" {
			return out, errcode.ErrProductPluginInvalid
		}
		if state.Account != row.AccountMask {
			err = m.repo.SaveMarketAccount(ctx, state.Account)
		}
	} else if row.AccountMask != "" {
		return out, errcode.ErrProductPluginConflict
	}
	return out, err
}
