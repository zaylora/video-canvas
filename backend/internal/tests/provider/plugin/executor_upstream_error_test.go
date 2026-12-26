package plugin_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"video-canvas/internal/provider/plugin"
	"video-canvas/internal/provider/pluginrunner"

	"video-canvas/internal/provider"
	"video-canvas/internal/provider/modelcfg"
	"video-canvas/internal/provider/pluginmeta"
)

// 上游非 2xx 时，宿主要把上游返回的错误原文（遮掉渠道 Key）带进 provider.Error.Upstream，最终给用户看；
// 插件写了 classifyError 时用它给的 message，没写时宿主自己从响应体里取。
func TestExecutorCarriesUpstreamErrorText(t *testing.T) {
	const plain = `
module.exports = {
  buildSubmitRequest: function(ctx) { return {method: "POST", path: "/run", json: {x: 1}}; },
  parseSubmitResponse: function(ctx, resp) { return {providerTaskId: "id"}; }
};`
	const classified = `
module.exports = {
  buildSubmitRequest: function(ctx) { return {method: "POST", path: "/run", json: {x: 1}}; },
  parseSubmitResponse: function(ctx, resp) { return {providerTaskId: "id"}; },
  classifyError: function(ctx, resp) { return {class: "moderation", message: "图片涉嫌违规 key=" + resp.body.key}; }
};`
	cases := []struct {
		name     string
		code     string
		status   int
		body     string
		class    provider.ErrorClass
		upstream string
	}{
		{"error 对象里的 message", plain, 400, `{"error":{"code":"","type":"new_api_error","message":"Unsupported input: prompt (request id: abc)"}}`,
			provider.ClassTerminal, "Unsupported input: prompt (request id: abc)"},
		{"顶层 message", plain, 400, `{"code":"bad","message":"invalid ratio"}`, provider.ClassTerminal, "invalid ratio"},
		{"error 是字符串", plain, 400, `{"error":"model not found"}`, provider.ClassTerminal, "model not found"},
		{"纯文本响应体", plain, 400, "  bad request: size\n", provider.ClassTerminal, "bad request: size"},
		{"取不到原文时说明 HTTP 状态", plain, 400, ``, provider.ClassTerminal, "上游返回 HTTP 400"},
		{"HTML 错误页不原样给用户", plain, 502, `<html><body>502 Bad Gateway</body></html>`, provider.ClassRetryable, "上游返回 HTTP 502"},
		{"5xx 也带原文", plain, 503, `{"error":{"message":"upstream overloaded"}}`, provider.ClassRetryable, "upstream overloaded"},
		{"余额不足也带原文", plain, 402, `{"error":{"message":"insufficient balance 0.00"}}`, provider.ClassProviderBalance, "insufficient balance 0.00"},
		{"原文里的渠道 Key 要遮掉", plain, 401, `{"error":{"message":"invalid key secret-value"}}`, provider.ClassTerminal, "invalid key ***"},
		{"插件 classifyError 给的原文", classified, 400, `{"key":"secret-value"}`, provider.ClassModeration, "图片涉嫌违规 key=***"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer upstream.Close()
			exec := testExecutor(t, tc.code, "secret-value")
			snap := testSnapshot(upstream.URL, tc.code, modelcfg.KindImage, pluginmeta.Auth{Type: pluginmeta.AuthBearer})
			snap.Plugin.Meta.Endpoints = map[string]pluginmeta.Endpoint{modelcfg.KindImage: {Mode: pluginmeta.ModeAsync}}
			_, err := exec.Submit(context.Background(), snap, provider.SubmitInput{Task: provider.TaskRef{ID: 1, UserID: 9}, Input: map[string]any{"prompt": "x"}})
			if err == nil || provider.ClassOf(err) != tc.class {
				t.Fatalf("分类应是 %s：%v", tc.class, err)
			}
			if got := provider.UpstreamOf(err); got != tc.upstream {
				t.Fatalf("上游原文应是 %q，实际 %q（%v）", tc.upstream, got, err)
			}
		})
	}
}

// 只有提交被明确拒绝才回到排队；不能靠插件自定义错误码或模糊匹配来重提。
func TestExecutorQueueFull(t *testing.T) {
	const plain = `module.exports={
 buildSubmitRequest: function(ctx){return {method:"POST",path:"/run",json:{x:1}};},
 parseSubmitResponse: function(ctx,resp){return {providerTaskId:"id"};}`
	const full = `{"error":{"message":"视频队列已满，请稍后重试"}}`
	const retry = `,classifyError:function(){return {class:"retryable",code:"queue_full"};}`
	const blocked = `,classifyError:function(){return {class:"moderation",message:"blocked"};}`
	const queueFull provider.ErrorClass = "queue_full"
	for _, tc := range []struct {
		name       string
		status     int
		body, hook string
		want       provider.ErrorClass
	}{
		{"明确拒绝", 503, full, "", queueFull},
		{"插件允许重试", 503, full, retry, queueFull},
		{"完整视频队列提示", 429, `{"message":"video queue is full"}`, "", queueFull},
		{"拒绝包含匹配", 429, `{"message":"video queue is full for another request"}`, "", provider.ClassRetryable},
		{"英文满队列", 429, `{"message":"Queue is full, try later"}`, "", queueFull},
		{"无关故障", 503, `{"message":"upstream unavailable"}`, retry, provider.ClassRetryable},
		{"只说繁忙", 503, `{"message":"queue is busy"}`, "", provider.ClassRetryable},
		{"引用提示词", 503, `{"message":"invalid prompt: queue full"}`, "", provider.ClassRetryable},
		{"其他状态码", 500, full, "", provider.ClassRetryable},
		{"插件拒绝", 503, full, blocked, provider.ClassModeration},
		{"疑似已有任务", 503, `{"message":"queue full","task_id":"t1"}`, "", provider.ClassSubmitUnknown},
		{"配额", 429, `{"message":"insufficient quota: queue full"}`, "", provider.ClassProviderBalance},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer server.Close()
			code := plain + tc.hook + "};"
			exec := testExecutor(t, code, "test-only")
			snap := testSnapshot(server.URL, code, modelcfg.KindImage, pluginmeta.Auth{Type: pluginmeta.AuthBearer})
			snap.Plugin.Meta.Endpoints = map[string]pluginmeta.Endpoint{modelcfg.KindImage: {Mode: pluginmeta.ModeAsync}}
			_, err := exec.Submit(context.Background(), snap, provider.SubmitInput{Task: provider.TaskRef{ID: 1, UserID: 9}, Input: map[string]any{"prompt": "x"}})
			if err == nil || provider.ClassOf(err) != tc.want {
				t.Fatalf("want %s, got %v", tc.want, err)
			}
		})
	}
}

func TestSubmitIncompleteRejection(t *testing.T) {
	const code = `module.exports={
        buildSubmitRequest: function(){return {method:"POST",path:"/run",json:{x:1}};},
        parseSubmitResponse: function(){return {providerTaskId:"id"};}
    };`
	const body = `{"message":"queue full"}`
	for _, tc := range []struct {
		name    string
		short   bool
		padding int
		want    provider.ErrorClass
	}{
		{"503 响应中途断开", true, 0, provider.ClassSubmitUnknown},
		{"有效拒绝后还有超限内容", false, 2, provider.ClassSubmitUnknown},
		{"响应恰好达到上限", false, 1, provider.ClassQueueFull},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				if tc.short {
					w.Header().Set("Content-Length", "80")
				}
				w.WriteHeader(http.StatusServiceUnavailable)
				_, _ = w.Write([]byte(body + strings.Repeat(" ", tc.padding)))
			}))
			defer server.Close()
			runner := plugin.NewInProcessRunnerClient(pluginrunner.NewServer(pluginrunner.Options{}).Handler())
			exec := plugin.New(plugin.Options{Runner: runner, Codes: codeStore{"code": code}, Secrets: secretResolver{value: "test-only"}, IPAllowed: allowLoopback, MaxResponseBytes: int64(len(body) + 1)})
			snap := testSnapshot(server.URL, code, modelcfg.KindImage, pluginmeta.Auth{Type: pluginmeta.AuthBearer})
			snap.Plugin.Meta.Endpoints = map[string]pluginmeta.Endpoint{modelcfg.KindImage: {Mode: pluginmeta.ModeAsync}}
			_, err := exec.Submit(context.Background(), snap, provider.SubmitInput{Task: provider.TaskRef{ID: 1, UserID: 9}, Input: map[string]any{"prompt": "x"}})
			if err == nil || provider.ClassOf(err) != tc.want {
				t.Fatalf("want %s, got %s (%v)", tc.want, provider.ClassOf(err), err)
			}
		})
	}
}
