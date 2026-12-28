package plugin_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"video-canvas/internal/provider"
	"video-canvas/internal/provider/modelcfg"
	"video-canvas/internal/provider/plugin"
	"video-canvas/internal/provider/pluginmeta"
	"video-canvas/internal/provider/pluginrunner"
	"video-canvas/plugins"
)

const haryaiTasks = "/api/v3/contents/generations/tasks"

// haryaiEnv 用真实 runner 预检并装载内置 haryai-video.js，元数据取自预检结果。
type haryaiEnv struct {
	exec *plugin.Executor
	meta *pluginmeta.Meta
	sha  string
}

func newHaryAIEnv(t *testing.T) *haryaiEnv {
	t.Helper()
	src, err := plugins.Source("haryai-video")
	if err != nil {
		t.Fatal(err)
	}
	code := string(src)
	runner := plugin.NewInProcessRunnerClient(pluginrunner.NewServer(pluginrunner.Options{}).Handler())
	pre, err := runner.Precheck(context.Background(), code)
	if err != nil || !pre.OK {
		t.Fatalf("内置 haryai-video.js 预检没有通过：%+v %v", pre, err)
	}
	meta, err := pluginmeta.Parse(pre.Meta)
	if err != nil {
		t.Fatal(err)
	}
	assets := &fakeAssets{userID: 9, files: map[uint64][]byte{5: []byte("five"), 6: []byte("six"), 7: []byte("seven")}}
	return &haryaiEnv{meta: meta, sha: pre.SHA256, exec: plugin.New(plugin.Options{
		Runner: runner, Codes: codeStore{"code": code}, Secrets: secretResolver{value: "sk-haryai"}, Assets: assets, IPAllowed: allowLoopback,
	})}
}

func (e *haryaiEnv) snapshot(baseURL string, settings map[string]any) *provider.Snapshot {
	ref := modelcfg.RefSpec{On: true, Max: 9, MaxMB: 10}
	return &provider.Snapshot{
		Model: provider.ModelSnapshot{Key: "m", Kind: "video", UpstreamModel: "doubao-seedance-2-6-261215", Capabilities: modelcfg.Capabilities{
			Ops:    []string{modelcfg.OpT2V, modelcfg.OpI2V, modelcfg.OpOmni},
			Refs:   modelcfg.Refs{Image: ref, Video: ref, Audio: ref},
			Prompt: modelcfg.PromptSpec{MaxLength: 10000},
		}},
		Channel:         provider.ChannelSnapshot{Key: "haryai-main", PluginKey: "haryai-video", PluginVersionID: 1, BaseURL: baseURL, Settings: settings},
		Plugin:          provider.PluginSnapshot{Key: "haryai-video", Version: e.meta.Version, SHA256: e.sha, Meta: *e.meta},
		ModelRevisionID: 1,
	}
}

func (e *haryaiEnv) submit(snap *provider.Snapshot, input map[string]any) (*provider.SubmitResult, error) {
	return e.exec.Submit(context.Background(), snap, provider.SubmitInput{Task: provider.TaskRef{ID: 1, UserID: 9}, Input: input})
}

func (e *haryaiEnv) query(baseURL string) (*provider.QueryResult, error) {
	return e.exec.Query(context.Background(), e.snapshot(baseURL, nil), provider.TaskRef{ID: 1, UserID: 9, ProviderTaskID: "task_1"})
}

type haryaiReq struct {
	Route, Auth string
	Body        map[string]any
}

// haryaiServer 对每个请求都返回同一个响应，并记下最后一个请求。
func haryaiServer(t *testing.T, status int, body string) (*haryaiReq, string) {
	t.Helper()
	last := &haryaiReq{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		last.Route, last.Auth, last.Body = r.Method+" "+r.URL.Path, r.Header.Get("Authorization"), nil
		_ = json.NewDecoder(r.Body).Decode(&last.Body)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	return last, srv.URL
}

// 文生视频：请求体是方舟格式，只有填了的参数，分辨率转小写。
func TestHaryAITextToVideoSubmit(t *testing.T) {
	req, base := haryaiServer(t, 200, `{"id":"task_1"}`)
	env := newHaryAIEnv(t)
	sub, err := env.submit(env.snapshot(base, nil), map[string]any{
		"prompt": "镜头推近", "op": "t2v", "duration": float64(5), "aspect_ratio": "9:16", "resolution": "720P", "generate_audio": false,
	})
	if err != nil || sub.ProviderTaskID != "task_1" || sub.Immediate != nil {
		t.Fatalf("提交结果不符：%+v %v", sub, err)
	}
	if req.Route != "POST "+haryaiTasks || req.Auth != "Bearer sk-haryai" {
		t.Fatalf("提交请求不符：%+v", req)
	}
	want := map[string]any{
		"model": "doubao-seedance-2-6-261215", "content": []any{map[string]any{"type": "text", "text": "镜头推近"}},
		"duration": float64(5), "ratio": "9:16", "resolution": "720p", "generate_audio": false,
	}
	if !reflect.DeepEqual(req.Body, want) {
		t.Fatalf("请求体不符：\n实际 %v\n期望 %v", req.Body, want)
	}
}

// 素材：一两张图是首尾帧，画幅跟随首帧；omni、超过两张图、带视频或音频时全部按参考素材传，画幅照填写的传。
func TestHaryAIMediaSubmit(t *testing.T) {
	const url = "https://cdn.example.com/a.png"
	cases := []struct {
		name     string
		input    map[string]any
		settings map[string]any
		ratio    string
		want     []string
	}{
		{"首帧", map[string]any{"op": "i2v", "images": []uint64{5}}, nil, "adaptive", []string{"image_url first_frame " + url}},
		{"首尾帧", map[string]any{"op": "i2v", "images": []uint64{5, 6}}, nil, "adaptive", []string{"image_url first_frame " + url, "image_url last_frame " + url}},
		{"三张图", map[string]any{"op": "i2v", "images": []uint64{5, 6, 7}}, nil, "16:9",
			[]string{"image_url reference_image " + url, "image_url reference_image " + url, "image_url reference_image " + url}},
		{"omni 单图", map[string]any{"op": "omni", "images": []uint64{5}}, nil, "16:9", []string{"image_url reference_image " + url}},
		{"图片加视频和音频", map[string]any{"op": "omni", "images": []uint64{5}, "videos": []uint64{6}, "audios": []uint64{7}}, nil, "16:9",
			[]string{"image_url reference_image " + url, "video_url reference_video " + url, "audio_url reference_audio " + url}},
		{"内联图片", map[string]any{"op": "i2v", "images": []uint64{5}}, map[string]any{"as": "dataUrl"}, "adaptive",
			[]string{"image_url first_frame data:image/png;base64,Zml2ZQ=="}},
	}
	env := newHaryAIEnv(t)
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req, base := haryaiServer(t, 200, `{"id":"task_1"}`)
			tc.input["prompt"], tc.input["aspect_ratio"] = "x", "16:9"
			if _, err := env.submit(env.snapshot(base, tc.settings), tc.input); err != nil {
				t.Fatal(err)
			}
			var got []string
			for _, raw := range req.Body["content"].([]any)[1:] {
				item := raw.(map[string]any)
				kind := item["type"].(string)
				got = append(got, kind+" "+item["role"].(string)+" "+item[kind].(map[string]any)["url"].(string))
			}
			if !reflect.DeepEqual(got, tc.want) || req.Body["ratio"] != tc.ratio {
				t.Fatalf("素材 %v，画幅 %v；期望 %v，%s", got, req.Body["ratio"], tc.want, tc.ratio)
			}
		})
	}
}

// 轮询：各状态的翻译；状态读不懂时继续等，成功但没有地址才算失败。
func TestHaryAIQuery(t *testing.T) {
	cases := []struct {
		name, body string
		status     string
		class      provider.ErrorClass
	}{
		{"排队", `{"id":"task_1","status":"queued"}`, provider.StatusQueued, ""},
		{"进行中", `{"id":"task_1","status":"running"}`, provider.StatusRunning, ""},
		{"成功", `{"id":"task_1","status":"succeeded","content":{"video_url":"https://cdn.example.com/v.mp4"}}`, provider.StatusSucceeded, ""},
		{"成功但没有地址", `{"id":"task_1","status":"succeeded"}`, provider.StatusFailed, provider.ClassTerminal},
		{"失败", `{"id":"task_1","status":"failed","error":{"code":"InternalServiceError","message":"m"}}`, provider.StatusFailed, provider.ClassTerminal},
		{"审核", `{"id":"task_1","status":"failed","error":{"code":"OutputVideoSensitiveContentDetected","message":"m"}}`, provider.StatusFailed, provider.ClassModeration},
		{"读不懂的响应", `{"id":"task_1","sta`, provider.StatusRunning, ""},
	}
	env := newHaryAIEnv(t)
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req, base := haryaiServer(t, 200, tc.body)
			q, err := env.query(base)
			if err != nil {
				t.Fatal(err)
			}
			if string(q.Status) != tc.status || q.ErrorClass != tc.class {
				t.Fatalf("结果不符：%+v", q)
			}
			if tc.status == provider.StatusSucceeded && (len(q.Outputs) != 1 || q.Outputs[0].URL != "https://cdn.example.com/v.mp4") {
				t.Fatalf("产物不符：%+v", q.Outputs)
			}
			if req.Route != "GET "+haryaiTasks+"/task_1" || req.Auth != "Bearer sk-haryai" {
				t.Fatalf("轮询请求不符：%+v", req)
			}
		})
	}
}

// 错误分类：提交结果不明时不重提；轮询只有明确回答查不到才算结束。
func TestHaryAIErrors(t *testing.T) {
	final, retry := provider.ClassTerminal, provider.ClassRetryable
	cases := []struct {
		status        int
		body, message string
		submit, query provider.ErrorClass
	}{
		{400, `{"error":{"code":"InvalidParameter","message":"原文一"}}`, "原文一", final, final},
		{400, `{"error":{"code":"InputImageSensitiveContentDetected","message":"原文二"}}`, "原文二", provider.ClassModeration, final},
		{401, `{"error":{"code":"","message":"原文三"}}`, "原文三", final, retry},
		{402, `{"error":{"code":"insufficient_user_quota","message":"原文四"}}`, "原文四", provider.ClassProviderBalance, retry},
		{402, `{"code":402,"message":"原文五"}`, "原文五", provider.ClassProviderBalance, retry},
		{404, `{"error":{"code":"NotFound","message":"原文六"}}`, "原文六", final, final},
		{429, `{"error":{"code":"RateLimitExceeded","message":"原文七"}}`, "原文七", retry, retry},
		{500, `{"error":{"code":"InternalServiceError","message":"原文八"}}`, "原文八", final, retry},
		{503, `{"error":{"code":"model_not_found","message":"原文九"}}`, "原文九", retry, retry},
		{502, `<html>bad gateway</html>`, "HaryAI 返回 HTTP 502", final, retry},
	}
	env := newHaryAIEnv(t)
	for _, tc := range cases {
		t.Run(tc.message, func(t *testing.T) {
			_, base := haryaiServer(t, tc.status, tc.body)
			_, submitErr := env.submit(env.snapshot(base, nil), map[string]any{"prompt": "x"})
			_, queryErr := env.query(base)
			if submitErr == nil || provider.ClassOf(submitErr) != tc.submit || !strings.Contains(submitErr.Error(), tc.message) {
				t.Fatalf("提交应是 %s 并带上原文：%v", tc.submit, submitErr)
			}
			if queryErr == nil || provider.ClassOf(queryErr) != tc.query || !strings.Contains(queryErr.Error(), tc.message) {
				t.Fatalf("轮询应是 %s 并带上原文：%v", tc.query, queryErr)
			}
		})
	}
}

// 2xx 但没有 id：没有任务号可查，按插件级失败处理。
func TestHaryAISubmitWithoutID(t *testing.T) {
	_, base := haryaiServer(t, 200, `{}`)
	env := newHaryAIEnv(t)
	_, err := env.submit(env.snapshot(base, nil), map[string]any{"prompt": "x"})
	var pe *provider.Error
	if !errors.As(err, &pe) || !pe.PluginFault {
		t.Fatalf("没有 id 应是插件级失败：%v", err)
	}
}
