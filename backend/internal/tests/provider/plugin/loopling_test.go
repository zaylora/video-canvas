package plugin_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"

	"video-canvas/internal/provider"
	"video-canvas/internal/provider/modelcfg"
	"video-canvas/internal/provider/plugin"
	"video-canvas/internal/provider/pluginmeta"
	"video-canvas/internal/provider/pluginrunner"
	"video-canvas/plugins"
)

// looplingEnv 用真实 runner 预检并装载内置 loopling-video.js，元数据取自预检结果。
type looplingEnv struct {
	exec *plugin.Executor
	meta *pluginmeta.Meta
	sha  string
}

func newLooplingEnv(t *testing.T) *looplingEnv {
	t.Helper()
	src, err := plugins.Source("loopling-video")
	if err != nil {
		t.Fatal(err)
	}
	code := string(src)
	runner := plugin.NewInProcessRunnerClient(pluginrunner.NewServer(pluginrunner.Options{}).Handler())
	pre, err := runner.Precheck(context.Background(), code)
	if err != nil {
		t.Fatal(err)
	}
	if !pre.OK {
		t.Fatalf("内置 loopling-video.js 预检没有通过：%+v", pre.Issues)
	}
	meta, err := pluginmeta.Parse(pre.Meta)
	if err != nil {
		t.Fatal(err)
	}
	assets := &fakeAssets{userID: 9, files: map[uint64][]byte{5: []byte("five"), 6: []byte("six"), 7: []byte("seven")}}
	return &looplingEnv{meta: meta, sha: pre.SHA256, exec: plugin.New(plugin.Options{
		Runner: runner, Codes: codeStore{"code": code}, Secrets: secretResolver{value: "sk-loopling"}, Assets: assets, IPAllowed: allowLoopback,
	})}
}

func (e *looplingEnv) snapshot(baseURL, upstream string) *provider.Snapshot {
	ref := modelcfg.RefSpec{On: true, Max: 9, MaxMB: 10}
	return &provider.Snapshot{
		Model: provider.ModelSnapshot{Key: "m", Kind: "video", UpstreamModel: upstream, Capabilities: modelcfg.Capabilities{
			Ops:    []string{modelcfg.OpT2V, modelcfg.OpI2V, modelcfg.OpOmni},
			Refs:   modelcfg.Refs{Image: ref, Video: ref, Audio: ref},
			Prompt: modelcfg.PromptSpec{MaxLength: 10000},
		}},
		Channel:         provider.ChannelSnapshot{Key: "loopling-main", PluginKey: "loopling-video", PluginVersionID: 1, BaseURL: baseURL},
		Plugin:          provider.PluginSnapshot{Key: "loopling-video", Version: e.meta.Version, SHA256: e.sha, Meta: *e.meta},
		ModelRevisionID: 1,
	}
}

func (e *looplingEnv) submit(snap *provider.Snapshot, input map[string]any) (*provider.SubmitResult, error) {
	return e.exec.Submit(context.Background(), snap, provider.SubmitInput{Task: provider.TaskRef{ID: 1, UserID: 9}, Input: input})
}

func (e *looplingEnv) query(baseURL string) (*provider.QueryResult, error) {
	return e.exec.Query(context.Background(), e.snapshot(baseURL, "m"), provider.TaskRef{ID: 1, UserID: 9, ProviderTaskID: "vgen_1"})
}

type looplingReq struct {
	Route, Auth, IdempotencyKey, File string
	Body                              map[string]any
}

// looplingUp 模拟 loopling：上传返回 file_<文件内容>，其余请求交给 reply（为空时返回实测形状的 202 提交响应）。
type looplingUp struct {
	mu    sync.Mutex
	reqs  []looplingReq
	reply func(w http.ResponseWriter, r *http.Request)
}

func (u *looplingUp) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	rec := looplingReq{Route: r.Method + " " + r.URL.Path, Auth: r.Header.Get("Authorization"), IdempotencyKey: r.Header.Get("Idempotency-Key")}
	if f, _, err := r.FormFile("file"); err == nil {
		raw, _ := io.ReadAll(f)
		rec.File = string(raw)
	} else {
		_ = json.NewDecoder(r.Body).Decode(&rec.Body)
	}
	u.mu.Lock()
	u.reqs = append(u.reqs, rec)
	u.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	switch {
	case u.reply != nil:
		u.reply(w, r)
	case r.URL.Path == "/v1/files":
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte(`{"id":"file_` + rec.File + `","object":"file"}`))
	default:
		w.WriteHeader(http.StatusAccepted)
		_, _ = w.Write([]byte(`{"id":"vgen_1","object":"video.generation","status":"queued","ink_reserved":8}`))
	}
}

func (u *looplingUp) all() []looplingReq {
	u.mu.Lock()
	defer u.mu.Unlock()
	return append([]looplingReq(nil), u.reqs...)
}

func looplingServer(t *testing.T, status int, body string) (*looplingUp, string) {
	t.Helper()
	up := &looplingUp{}
	if status != 0 {
		up.reply = func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(status)
			_, _ = w.Write([]byte(body))
		}
	}
	srv := httptest.NewServer(up)
	t.Cleanup(srv.Close)
	return up, srv.URL
}

// 文生视频：没有素材就不上传，直接带 Idempotency-Key 提交；请求体只有填了的参数，分辨率转小写。
func TestLooplingTextToVideoSubmit(t *testing.T) {
	up, base := looplingServer(t, 0, "")
	env := newLooplingEnv(t)
	sub, err := env.submit(env.snapshot(base, "seedance-2.6"), map[string]any{
		"prompt": "镜头推近", "op": "t2v", "duration": float64(5), "aspect_ratio": "9:16", "resolution": "720P", "generate_audio": false, "seed": float64(7),
	})
	if err != nil || sub.ProviderTaskID != "vgen_1" || sub.Immediate != nil {
		t.Fatalf("提交结果不符：%+v %v", sub, err)
	}
	reqs := up.all()
	if len(reqs) != 1 || reqs[0].Route != "POST /v1/video/generations" || reqs[0].Auth != "Bearer sk-loopling" || len(reqs[0].IdempotencyKey) != 36 {
		t.Fatalf("应只有一次带 Key 和 Idempotency-Key 的提交：%+v", reqs)
	}
	want := map[string]any{
		"model": "seedance-2.6", "prompt": "镜头推近", "duration": float64(5), "aspect_ratio": "9:16", "resolution": "720p",
		"generate_audio": false, "seed": float64(7), "metadata": map[string]any{"client": "video-canvas"},
	}
	if !reflect.DeepEqual(reqs[0].Body, want) {
		t.Fatalf("请求体不符：\n实际 %v\n期望 %v", reqs[0].Body, want)
	}
}

// 素材逐个上传后用 file_ ID 提交：一两张图是首尾帧；omni、超过两张图、带视频或音频时全部按参考素材传。
func TestLooplingMediaSubmit(t *testing.T) {
	cases := []struct {
		name  string
		input map[string]any
		files []string
		want  map[string]any
	}{
		{"首帧", map[string]any{"op": "i2v", "images": []uint64{5}}, []string{"five"}, map[string]any{"first_frame_url": "file_five"}},
		{"首尾帧", map[string]any{"op": "i2v", "images": []uint64{5, 6}}, []string{"five", "six"},
			map[string]any{"first_frame_url": "file_five", "last_frame_url": "file_six"}},
		{"三张图", map[string]any{"op": "i2v", "images": []uint64{5, 6, 7}}, []string{"five", "six", "seven"},
			map[string]any{"reference_image_urls": []any{"file_five", "file_six", "file_seven"}}},
		{"omni 单图", map[string]any{"op": "omni", "images": []uint64{5}}, []string{"five"}, map[string]any{"reference_image_urls": []any{"file_five"}}},
		{"图片加视频和音频", map[string]any{"op": "omni", "images": []uint64{5}, "videos": []uint64{6}, "audios": []uint64{7}}, []string{"five", "six", "seven"},
			map[string]any{"reference_image_urls": []any{"file_five"}, "reference_video_urls": []any{"file_six"}, "reference_audio_urls": []any{"file_seven"}}},
	}
	env := newLooplingEnv(t)
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			up, base := looplingServer(t, 0, "")
			tc.input["prompt"] = "x"
			if _, err := env.submit(env.snapshot(base, "seedance-2.6"), tc.input); err != nil {
				t.Fatal(err)
			}
			reqs := up.all()
			var files []string
			for _, r := range reqs[:len(reqs)-1] {
				if r.Route != "POST /v1/files" || r.Auth != "Bearer sk-loopling" {
					t.Fatalf("提交前应只有上传请求：%+v", r)
				}
				files = append(files, r.File)
			}
			body := reqs[len(reqs)-1].Body
			for _, k := range []string{"model", "prompt", "metadata"} {
				delete(body, k)
			}
			if !reflect.DeepEqual(files, tc.files) || !reflect.DeepEqual(body, tc.want) {
				t.Fatalf("上传 %v，素材字段 %v；期望 %v，%v", files, body, tc.files, tc.want)
			}
		})
	}
}

// 重试提交：宿主带回第一次存下的准备结果，Idempotency-Key 和请求体都不变，素材不再上传；新任务用新的 Key。
func TestLooplingRetryKeepsIdempotencyKey(t *testing.T) {
	up, base := looplingServer(t, 0, "")
	env := newLooplingEnv(t)
	snap := env.snapshot(base, "seedance-2.6")
	var saved json.RawMessage
	in := provider.SubmitInput{
		Task: provider.TaskRef{ID: 1, UserID: 9}, Input: map[string]any{"prompt": "x", "op": "i2v", "images": []uint64{5}},
		OnPrepared: func(_ context.Context, prepared json.RawMessage) error {
			if got := up.all(); got[len(got)-1].Route != "POST /v1/files" {
				t.Errorf("提交前就应存下 Idempotency-Key：%+v", got)
			}
			saved = append(json.RawMessage(nil), prepared...)
			return nil
		},
	}
	if _, err := env.exec.Submit(context.Background(), snap, in); err != nil {
		t.Fatal(err)
	}
	in.Task.Prepared = saved
	if _, err := env.exec.Submit(context.Background(), snap, in); err != nil {
		t.Fatal(err)
	}
	reqs := up.all()
	if len(reqs) != 3 || reqs[1].IdempotencyKey == "" || !reflect.DeepEqual(reqs[1], reqs[2]) {
		t.Fatalf("重试应原样重发提交、不再上传：%+v", reqs)
	}
	in.Task.Prepared = nil
	if _, err := env.exec.Submit(context.Background(), snap, in); err != nil {
		t.Fatal(err)
	}
	if again := up.all(); again[len(again)-1].IdempotencyKey == reqs[1].IdempotencyKey {
		t.Fatal("新任务应使用新的 Idempotency-Key")
	}
}

// Key 只发往 loopling.ai：渠道地址是别的域名时不发任何请求，按插件级失败处理。
func TestLooplingRefusesOtherBaseURL(t *testing.T) {
	env := newLooplingEnv(t)
	for _, base := range []string{"https://example.com", "http://loopling.ai", "https://loopling.ai.example.com", "https://api.loopling.ai", "https://loopling.ai/v1"} {
		_, err := env.submit(env.snapshot(base, "m"), map[string]any{"prompt": "x"})
		var pe *provider.Error
		if !errors.As(err, &pe) || !pe.PluginFault || !strings.Contains(err.Error(), "base_url") {
			t.Fatalf("%s 应被拒绝：%v", base, err)
		}
	}
}

// 轮询：各状态的翻译；实际扣费只在上游给出数字时带上；成功但没有地址、状态读不懂时继续等，结果已删除才算失败。
func TestLooplingQuery(t *testing.T) {
	charged, partial, full := 0.08, 40, 100
	cases := []struct {
		name, body string
		want       provider.QueryResult
	}{
		{"排队", `{"id":"vgen_1","status":"queued","deadline_at":"2026-12-23T15:00:00.000Z"}`, provider.QueryResult{Status: provider.StatusQueued}},
		{"进行中", `{"id":"vgen_1","status":"running","progress":40}`, provider.QueryResult{Status: provider.StatusRunning, Progress: &partial}},
		{"成功", `{"id":"vgen_1","status":"succeeded","usd_payg_charged":0.08,"video":{"url":"https://cdn.example.com/v.mp4"}}`,
			provider.QueryResult{Status: provider.StatusSucceeded, Progress: &full, ProviderCost: &charged}},
		{"成功但没给扣费", `{"id":"vgen_1","status":"succeeded","usd_payg_charged":null,"video":{"url":"https://cdn.example.com/v.mp4"}}`,
			provider.QueryResult{Status: provider.StatusSucceeded, Progress: &full}},
		{"成功但地址未就绪", `{"id":"vgen_1","status":"succeeded"}`, provider.QueryResult{Status: provider.StatusRunning}},
		{"结果已删除", `{"id":"vgen_1","status":"succeeded","result_expired":true}`, provider.QueryResult{Status: provider.StatusFailed, ErrorClass: provider.ClassTerminal}},
		{"审核", `{"id":"vgen_1","status":"failed","error":{"code":"content_rejected","message":"m"}}`, provider.QueryResult{Status: provider.StatusFailed, ErrorClass: provider.ClassModeration, ErrorMessage: "m"}},
		{"超时", `{"id":"vgen_1","status":"failed","error":{"code":"timeout","message":"m"}}`, provider.QueryResult{Status: provider.StatusFailed, ErrorClass: provider.ClassTerminal, ErrorMessage: "m"}},
		{"已取消", `{"id":"vgen_1","status":"cancelled"}`, provider.QueryResult{Status: provider.StatusFailed, ErrorClass: provider.ClassTerminal}},
		{"未知状态", `{"id":"vgen_1","status":"weird"}`, provider.QueryResult{Status: provider.StatusRunning}},
		{"读不懂的响应", `{"id":"vgen_1","sta`, provider.QueryResult{Status: provider.StatusRunning}},
	}
	env := newLooplingEnv(t)
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			up, base := looplingServer(t, 200, tc.body)
			q, err := env.query(base)
			if err != nil {
				t.Fatal(err)
			}
			if q.Status != tc.want.Status || !reflect.DeepEqual(q.Progress, tc.want.Progress) || q.ErrorClass != tc.want.ErrorClass || !reflect.DeepEqual(q.ProviderCost, tc.want.ProviderCost) {
				t.Fatalf("结果不符：%+v，期望 %+v", q, tc.want)
			}
			if q.Status == provider.StatusFailed && (q.ErrorMessage == "" || (tc.want.ErrorMessage != "" && q.ErrorMessage != tc.want.ErrorMessage)) {
				t.Fatalf("失败原因应是上游原文：%q", q.ErrorMessage)
			}
			if q.Status == provider.StatusSucceeded && (len(q.Outputs) != 1 || q.Outputs[0].URL != "https://cdn.example.com/v.mp4" || q.Outputs[0].MediaType != "video") {
				t.Fatalf("产物不符：%+v", q.Outputs)
			}
			if got := up.all()[0]; got.Route != "GET /v1/video/generations/vgen_1" || got.Auth != "Bearer sk-loopling" {
				t.Fatalf("轮询请求不符：%+v", got)
			}
		})
	}
}

// 取消：POST 到任务的 cancel 地址；上游已开始渲染时返回 409，错误交给宿主记日志。
func TestLooplingCancel(t *testing.T) {
	env := newLooplingEnv(t)
	ref := provider.TaskRef{ID: 1, UserID: 9, ProviderTaskID: "vgen_1"}
	up, base := looplingServer(t, 200, `{"id":"vgen_1","status":"cancelled"}`)
	if err := env.exec.Cancel(context.Background(), env.snapshot(base, "m"), ref); err != nil {
		t.Fatal(err)
	}
	if got := up.all()[0]; got.Route != "POST /v1/video/generations/vgen_1/cancel" || got.Auth != "Bearer sk-loopling" {
		t.Fatalf("取消请求不符：%+v", got)
	}
	_, base = looplingServer(t, 409, `{"error":{"type":"invalid_request_error","code":"not_cancellable","message":"m"}}`)
	if err := env.exec.Cancel(context.Background(), env.snapshot(base, "m"), ref); err == nil {
		t.Fatal("上游拒绝取消时应返回错误")
	}
}

// 非 2xx：提交时网关页、409、429、500 原样重试，其余是最终结果；轮询时只有查不到才算失败。
func TestLooplingClassifyHTTPErrors(t *testing.T) {
	envelope := func(typ, code string) string {
		return `{"error":{"type":"` + typ + `","code":"` + code + `","message":"原文 ` + code + `","request_id":"r"}}`
	}
	const retry, final = provider.ClassRetryable, provider.ClassTerminal
	cases := []struct {
		status        int
		body, message string
		submit, query provider.ErrorClass
	}{
		{400, envelope("invalid_request_error", "invalid_duration"), "原文 invalid_duration", final, final},
		{401, envelope("authentication_error", "invalid_api_key"), "原文 invalid_api_key", final, retry},
		{402, envelope("insufficient_ink_error", "insufficient_ink"), "原文 insufficient_ink", provider.ClassProviderBalance, retry},
		{404, envelope("not_found_error", "generation_not_found"), "原文 generation_not_found", final, final},
		{409, envelope("invalid_request_error", "idempotency_conflict"), "原文 idempotency_conflict", retry, retry},
		{422, envelope("invalid_request_error", "content_rejected"), "原文 content_rejected", provider.ClassModeration, retry},
		{429, envelope("rate_limit_error", "rate_limit_exceeded"), "原文 rate_limit_exceeded", retry, retry},
		{500, envelope("server_error", "internal_error"), "原文 internal_error", retry, retry},
		{502, envelope("provider_error", "provider_error"), "原文 provider_error", final, retry},
		{503, envelope("provider_error", "provider_unavailable"), "原文 provider_unavailable", final, retry},
		{502, `<html>bad gateway</html>`, "loopling 返回 HTTP 502", retry, retry},
		{404, `not found`, "loopling 返回 HTTP 404", retry, retry},
	}
	env := newLooplingEnv(t)
	for _, tc := range cases {
		t.Run(tc.message, func(t *testing.T) {
			_, base := looplingServer(t, tc.status, tc.body)
			_, submitErr := env.submit(env.snapshot(base, "m"), map[string]any{"prompt": "x"})
			_, queryErr := env.query(base)
			for name, got := range map[string]struct {
				err  error
				want provider.ErrorClass
			}{"提交": {submitErr, tc.submit}, "轮询": {queryErr, tc.query}} {
				if got.err == nil || provider.ClassOf(got.err) != got.want || !strings.Contains(got.err.Error(), tc.message) {
					t.Fatalf("%s应是 %s 并带上原文 %q：%v", name, got.want, tc.message, got.err)
				}
			}
		})
	}
}

// 2xx 但没有 id：没有任务号可查，按插件级失败处理。
func TestLooplingSubmitWithoutID(t *testing.T) {
	_, base := looplingServer(t, 202, `{}`)
	env := newLooplingEnv(t)
	for _, input := range []map[string]any{{"prompt": "x"}, {"prompt": "x", "op": "i2v", "images": []uint64{5}}} {
		_, err := env.submit(env.snapshot(base, "m"), input)
		var pe *provider.Error
		if !errors.As(err, &pe) || !pe.PluginFault {
			t.Fatalf("没有 id 应是插件级失败：%v", err)
		}
	}
}
