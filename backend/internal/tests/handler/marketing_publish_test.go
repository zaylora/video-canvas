package handler_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"

	"github.com/gin-gonic/gin"

	. "video-canvas/internal/handler"
	"video-canvas/internal/middleware"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/pkg/utils"
	"video-canvas/internal/router"
	"video-canvas/internal/service"
	"video-canvas/internal/uploadpost"
)

// 本文件测试营销成片发布接口：只对管理员开放、参数校验、没配置时的业务错误、查状态的成功响应。
// 路由用真实的 router.New（含 JWTAuth、RequireAdmin）；发布客户端是内存 fake。发布成功的完整流程见 service 的集成测试。

const (
	mpJWTSecret = "marketing-publish-secret"
	mpAdmin     = 2
	mpNormal    = 3
)

// mpPublisher 只回状态查询。
type mpPublisher struct{}

func (mpPublisher) Publish(context.Context, *uploadpost.Request) (*uploadpost.Result, error) {
	return &uploadpost.Result{Status: uploadpost.StatusPending}, nil
}

func (mpPublisher) Status(_ context.Context, requestID, _, _ string) (*uploadpost.Result, error) {
	return &uploadpost.Result{RequestID: requestID, Status: uploadpost.StatusCompleted, PostURL: "https://www.tiktok.com/@brand/video/1"}, nil
}

type mpEnv struct {
	engine *gin.Engine
	tokens map[int]string
}

func newMpEnv(t *testing.T, pub service.MarketingPublisher) *mpEnv {
	t.Helper()
	svc := service.NewMarketingService(service.MarketingDeps{Publisher: pub, PublishUser: "brand"})
	roles := map[uint64]string{mpAdmin: model.RoleAdmin, mpNormal: model.RoleUser}
	stateLookup := func(_ context.Context, id uint64) (*middleware.UserState, error) {
		role, ok := roles[id]
		if !ok {
			return nil, nil
		}
		return &middleware.UserState{Role: role, Status: model.UserStatusActive}, nil
	}
	roleLookup := func(_ context.Context, id uint64) (string, error) { return roles[id], nil }
	env := &mpEnv{tokens: map[int]string{}}
	for id := range roles {
		tok, _, err := utils.GenerateToken(uint(id), "u"+strconv.Itoa(int(id)), 0, mpJWTSecret, "test", 1)
		if err != nil {
			t.Fatal(err)
		}
		env.tokens[int(id)] = tok
	}
	env.engine = router.New(gin.TestMode, mpJWTSecret, router.Handlers{Marketing: NewMarketingHandler(svc), AdminRole: roleLookup, UserState: stateLookup})
	return env
}

func (e *mpEnv) do(method, path string, body any, user int) shResp {
	raw, _ := json.Marshal(body)
	req := httptest.NewRequest(method, path, bytes.NewReader(raw))
	req.Header.Set("Content-Type", "application/json")
	if user > 0 {
		req.Header.Set("Authorization", "Bearer "+e.tokens[user])
	}
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	var parsed struct {
		Code int             `json:"code"`
		Msg  string          `json:"msg"`
		Data json.RawMessage `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &parsed)
	return shResp{Status: w.Code, Code: parsed.Code, Msg: parsed.Msg, Data: parsed.Data, Raw: w.Body.String(), Header: w.Header()}
}

var mpPublishPath = "/api/v1/marketing-scripts/" + idcodec.Encode(1) + "/publish"

func mpBody() map[string]any {
	return map[string]any{"idempotency_key": "click-1", "task_id": 7, "caption": "Morning mist"}
}

func TestMarketingPublish_AdminOnly(t *testing.T) {
	e := newMpEnv(t, mpPublisher{})
	if r := e.do(http.MethodPost, mpPublishPath, mpBody(), 0); r.Status != http.StatusUnauthorized {
		t.Fatalf("未登录应 401：%d", r.Status)
	}
	if r := e.do(http.MethodPost, mpPublishPath, mpBody(), mpNormal); r.Status != http.StatusForbidden {
		t.Fatalf("站点共用一个 Upload-Post 账号，普通用户应 403：%d %s", r.Status, r.Raw)
	}
	if r := e.do(http.MethodGet, "/api/v1/marketing-publish/status?request_id=r&platform=tiktok", nil, mpNormal); r.Status != http.StatusForbidden {
		t.Fatalf("查状态同样只对管理员开放：%d", r.Status)
	}
}

func TestMarketingPublish_Validation(t *testing.T) {
	e := newMpEnv(t, mpPublisher{})
	for _, body := range []map[string]any{
		{"task_id": 7, "caption": "x"},                                // 缺幂等键
		{"idempotency_key": "k", "caption": "x"},                      // 缺成片
		{"idempotency_key": "k", "task_id": 7},                        // 缺文案
		{"idempotency_key": "k", "task_id": 7, "caption": longText()}, // 文案超长
	} {
		e.do(http.MethodPost, mpPublishPath, body, mpAdmin).want(t, http.StatusBadRequest, 10001)
	}
	e.do(http.MethodGet, "/api/v1/marketing-publish/status?request_id=r&platform=douyin", nil, mpAdmin).want(t, http.StatusBadRequest, 10001)
	e.do(http.MethodGet, "/api/v1/marketing-publish/status?platform=tiktok", nil, mpAdmin).want(t, http.StatusBadRequest, 10001)
}

func TestMarketingPublish_NotConfigured(t *testing.T) {
	e := newMpEnv(t, nil)
	e.do(http.MethodPost, mpPublishPath, mpBody(), mpAdmin).want(t, http.StatusServiceUnavailable, 68019)
	e.do(http.MethodGet, "/api/v1/marketing-publish/status?request_id=r&platform=tiktok", nil, mpAdmin).want(t, http.StatusServiceUnavailable, 68019)
}

func TestMarketingPublish_Status(t *testing.T) {
	e := newMpEnv(t, mpPublisher{})
	r := e.do(http.MethodGet, "/api/v1/marketing-publish/status?request_id=vc-1&platform=tiktok", nil, mpAdmin).want(t, http.StatusOK, 0)
	got := r.obj(t)
	if got["request_id"] != "vc-1" || got["platform"] != "tiktok" || got["status"] != "completed" || got["post_url"] != "https://www.tiktok.com/@brand/video/1" {
		t.Fatalf("状态视图：%v", got)
	}
}

func longText() string { return string(bytes.Repeat([]byte("a"), 2201)) }
