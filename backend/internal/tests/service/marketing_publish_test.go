package service_test

import (
	"context"
	"errors"
	"io"
	"testing"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/provider"
	. "video-canvas/internal/service"
	"video-canvas/internal/service/stepfake"
	"video-canvas/internal/uploadpost"
)

// 本文件测试营销成片发布（Upload-Post）：只在配置了发布时提供、只发 TikTok / Reels 的成功成片、错误转换和不确定结果。
// 发布客户端用内存 fake，不访问外网。

// fakePublisher 记录发布请求，按预设返回结果。
type fakePublisher struct {
	reqs     []*uploadpost.Request
	files    []string
	res      *uploadpost.Result
	err      error
	statusFn func(requestID, platform string) (*uploadpost.Result, error)
}

func (p *fakePublisher) Publish(_ context.Context, req *uploadpost.Request) (*uploadpost.Result, error) {
	p.reqs = append(p.reqs, req)
	if req.Video.Body != nil {
		b, _ := io.ReadAll(req.Video.Body)
		p.files = append(p.files, string(b))
	}
	if p.err != nil {
		return nil, p.err
	}
	res := *p.res
	res.RequestID = req.RequestID
	return &res, nil
}

func (p *fakePublisher) Status(_ context.Context, requestID, _, platform string) (*uploadpost.Result, error) {
	return p.statusFn(requestID, platform)
}

// withPublisher 用当前依赖加上发布客户端重新组装营销服务。
func (e *mktEnv) withPublisher(p MarketingPublisher) {
	e.svc = NewMarketingService(MarketingDeps{Repo: e.repo, Steps: e.reg, Resolver: e.resolver, Caller: e.caller, Models: e.models, Assets: e.assets,
		Tasks: e.taskSvc, Canvases: e.canvases, Credits: stepfake.Policy{Initial: e.initial}, Broadcaster: e.bc, Publisher: p, PublishUser: "brand"})
	e.taskSvc.SetTaskObserver(e.svc)
}

// publishedTake 建指定平台的项目、跑完第一轮、给第一份脚本出一条成功的成片（视频素材 91），返回脚本 id 与任务 id。
func (e *mktEnv) publishedTake(platform string) (idcodec.ID, uint64) {
	e.t.Helper()
	st := mktSettings()
	st.Platform = platform // 旁白语言沿用默认的中文：假模型的回复是中文
	v := e.createProject(st)
	e.runRound(&v.Rounds[0])
	r := e.round(v.ID, v.Rounds[0].ID)
	if len(r.Scripts) == 0 {
		e.t.Fatalf("轮次没有脚本：%s %s", r.Status, r.Error)
	}
	sc := r.Scripts[0]
	if _, err := e.render(sc.ID, "k-"+platform); err != nil {
		e.t.Fatal(err)
	}
	e.assets.put(e.user, 91, "video", "video/mp4", 15000)
	task := e.scriptTasks(sc.ID)[0]
	e.finishTask(task, model.TaskSucceeded, "", []model.TaskOutput{{AssetID: 91, URL: "https://x/v.mp4", MediaType: "video"}})
	return sc.ID, task.ID
}

func publishReq(taskID uint64) *model.PublishMarketingTakeReq {
	return &model.PublishMarketingTakeReq{IdempotencyKey: "click-1", TaskID: taskID, Caption: "  Morning mist, all day  "}
}

func TestMarketing_Publish_OffByDefault(t *testing.T) {
	env := newMktEnv(t, 300)
	if got := env.svc.Options().PublishPlatforms; len(got) != 0 {
		t.Fatalf("没配置发布时选项里没有可发布平台：%v", got)
	}
	_, err := env.svc.PublishTake(context.Background(), env.user, 1, publishReq(1))
	wantMktCode(t, err, errcode.ErrMarketingPublishOff.Code)
	_, err = env.svc.PublishStatus(context.Background(), "r", "tiktok")
	wantMktCode(t, err, errcode.ErrMarketingPublishOff.Code)
}

func TestMarketing_Publish_TikTokTake(t *testing.T) {
	env := newMktEnv(t, 300)
	pub := &fakePublisher{res: &uploadpost.Result{Status: uploadpost.StatusPending}}
	env.withPublisher(pub)
	if got := env.svc.Options().PublishPlatforms; len(got) != 2 || got[0] != "tiktok" || got[1] != "reels" {
		t.Fatalf("配置后可发布 TikTok 与 Reels：%v", got)
	}
	sc, task := env.publishedTake("tiktok")
	ctx := context.Background()
	v, err := env.svc.PublishTake(ctx, env.user, uint64(sc), publishReq(task))
	if err != nil {
		t.Fatal(err)
	}
	if v.Status != uploadpost.StatusPending || v.Platform != "tiktok" || v.RequestID == "" {
		t.Fatalf("视图：%+v", v)
	}
	r := pub.reqs[0]
	if r.User != "brand" || len(r.Platforms) != 1 || r.Platforms[0] != "tiktok" || r.Title != "Morning mist, all day" || !r.AIGenerated {
		t.Fatalf("发布请求：profile、平台、去掉首尾空白的文案、AI 标注：%+v", r)
	}
	if r.RequestID != v.RequestID || pub.files[0] != "12345678" {
		t.Fatalf("request_id 与上传的视频内容：%+v %q", r, pub.files)
	}
	// 同一次点击重试（同一个幂等键）算出同一个 request_id，Upload-Post 据此去重；换了幂等键就是新的一次发布
	again, _ := env.svc.PublishTake(ctx, env.user, uint64(sc), publishReq(task))
	other := publishReq(task)
	other.IdempotencyKey = "click-2"
	next, _ := env.svc.PublishTake(ctx, env.user, uint64(sc), other)
	if again.RequestID != v.RequestID || next.RequestID == v.RequestID {
		t.Fatalf("幂等：%s %s %s", v.RequestID, again.RequestID, next.RequestID)
	}
}

func TestMarketing_Publish_ReelsMapsToInstagramAndRemoteURL(t *testing.T) {
	env := newMktEnv(t, 300)
	pub := &fakePublisher{res: &uploadpost.Result{Status: uploadpost.StatusPending}}
	env.withPublisher(pub)
	sc, task := env.publishedTake("reels")
	remote := &remoteAssets{mktAssets: env.assets}
	env.svc = NewMarketingService(MarketingDeps{Repo: env.repo, Steps: env.reg, Resolver: env.resolver, Caller: env.caller, Models: env.models,
		Assets: remote, Tasks: env.taskSvc, Canvases: env.canvases, Credits: stepfake.Policy{Initial: env.initial}, Broadcaster: env.bc,
		Publisher: pub, PublishUser: "brand"})
	v, err := env.svc.PublishTake(context.Background(), env.user, uint64(sc), publishReq(task))
	if err != nil || v.Platform != "reels" {
		t.Fatalf("%v %+v", err, v)
	}
	r := pub.reqs[0]
	if r.Platforms[0] != "instagram" || r.Video.URL != "https://cdn.test/k91" || r.Video.Body != nil {
		t.Fatalf("Reels 发到 instagram；对象存储的素材让 Upload-Post 按地址拉：%+v", r)
	}
}

// remoteAssets 把素材当成对象存储里的：带公网地址。
type remoteAssets struct{ *mktAssets }

func (a *remoteAssets) Open(ctx context.Context, userID, id uint64) (*provider.AssetFile, error) {
	f, err := a.mktAssets.Open(ctx, userID, id)
	if err != nil {
		return nil, err
	}
	f.Remote, f.URL = true, "https://cdn.test/"+f.Asset.StorageKey
	return f, nil
}

func TestMarketing_Publish_Refusals(t *testing.T) {
	env := newMktEnv(t, 300)
	pub := &fakePublisher{res: &uploadpost.Result{Status: uploadpost.StatusPending}}
	env.withPublisher(pub)
	ctx := context.Background()

	// 抖音等国内平台不在 Upload-Post 的覆盖范围
	_, scripts := env.readyScripts()
	_, err := env.svc.PublishTake(ctx, env.user, uint64(scripts[0].ID), publishReq(1))
	wantMktCode(t, err, errcode.ErrMarketingPublishPlatform.Code)

	sc, task := env.publishedTake("tiktok")
	// 不是这份脚本的成片、还没出片成功
	_, err = env.svc.PublishTake(ctx, env.user, uint64(sc), publishReq(task+999))
	wantMktCode(t, err, errcode.ErrMarketingPublishTake.Code)
	// 别人的脚本按不存在处理
	_, err = env.svc.PublishTake(ctx, env.user+1, uint64(sc), publishReq(task))
	wantMktCode(t, err, errcode.ErrMarketingNotFound.Code)
	// 文案只有空白
	blank := publishReq(task)
	blank.Caption = "   "
	_, err = env.svc.PublishTake(ctx, env.user, uint64(sc), blank)
	wantMktCode(t, err, errcode.ErrInvalidParams.Code)
	if len(pub.reqs) != 0 {
		t.Fatalf("被拦下的都不应发出：%d", len(pub.reqs))
	}

	// Upload-Post 明确拒绝：带上对方的原因；429 是套餐上限
	pub.err = &uploadpost.RejectedError{Status: 400, Message: "Profile brand has no Tiktok account configured"}
	_, err = env.svc.PublishTake(ctx, env.user, uint64(sc), publishReq(task))
	var e *errcode.Error
	if !errors.As(err, &e) || e.Code != errcode.ErrMarketingPublishRejected.Code || e.Msg != "Upload-Post 拒绝了这次发布：Profile brand has no Tiktok account configured" {
		t.Fatalf("68022 带原因：%v", err)
	}
	pub.err = &uploadpost.RejectedError{Status: 429, Message: "This upload would exceed your monthly limit."}
	_, err = env.svc.PublishTake(ctx, env.user, uint64(sc), publishReq(task))
	wantMktCode(t, err, errcode.ErrMarketingPublishLimit.Code)
}

func TestMarketing_Publish_UnknownIsNotAnError(t *testing.T) {
	env := newMktEnv(t, 300)
	pub := &fakePublisher{res: &uploadpost.Result{Status: uploadpost.StatusUnknown, Message: uploadpost.UnknownMessage}}
	env.withPublisher(pub)
	sc, task := env.publishedTake("tiktok")
	v, err := env.svc.PublishTake(context.Background(), env.user, uint64(sc), publishReq(task))
	if err != nil || v.Status != uploadpost.StatusUnknown || v.Message != uploadpost.UnknownMessage || v.RequestID == "" {
		t.Fatalf("结果不确定时原样告诉前端（带 request_id 供查询），不是报错：%v %+v", err, v)
	}
	if len(pub.reqs) != 1 {
		t.Fatalf("服务不自己重发：%d", len(pub.reqs))
	}
}

func TestMarketing_PublishStatus(t *testing.T) {
	env := newMktEnv(t, 300)
	var gotPlatform string
	pub := &fakePublisher{statusFn: func(requestID, platform string) (*uploadpost.Result, error) {
		gotPlatform = platform
		return &uploadpost.Result{RequestID: requestID, Status: uploadpost.StatusCompleted, PostURL: "https://www.instagram.com/reel/abc/"}, nil
	}}
	env.withPublisher(pub)
	ctx := context.Background()
	v, err := env.svc.PublishStatus(ctx, "vc-1", "reels")
	if err != nil || v.Status != uploadpost.StatusCompleted || v.Platform != "reels" || v.PostURL == "" || gotPlatform != "instagram" {
		t.Fatalf("查状态：%v %+v %q", err, v, gotPlatform)
	}
	pub.statusFn = func(string, string) (*uploadpost.Result, error) { return nil, errors.New("upload-post 502") }
	v, err = env.svc.PublishStatus(ctx, "vc-1", "tiktok")
	if err != nil || v.Status != uploadpost.StatusUnknown {
		t.Fatalf("查询失败返回 unknown，不当成发布失败：%v %+v", err, v)
	}
	_, err = env.svc.PublishStatus(ctx, "vc-1", "douyin")
	wantMktCode(t, err, errcode.ErrMarketingPublishPlatform.Code)
}
