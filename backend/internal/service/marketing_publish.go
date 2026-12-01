package service

import (
	"context"
	"errors"
	"strconv"
	"strings"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/provider"
	"video-canvas/internal/uploadpost"
)

// MarketingPublisher 是成片发布能力（uploadpost.Client 实现）。
type MarketingPublisher interface {
	// Publish 发布一条视频：*uploadpost.RejectedError 表示对方明确拒绝；结果不确定时返回 Status=unknown 而不是 error，调用方不能重发。
	Publish(ctx context.Context, req *uploadpost.Request) (*uploadpost.Result, error)
	// Status 按 request_id 查询发布状态；platform 是 Upload-Post 的平台名，只看这个平台的结果。
	Status(ctx context.Context, requestID, jobID, platform string) (*uploadpost.Result, error)
}

// publishOrder 是可以发布的营销平台，按 /marketing/options 的展示顺序。
var publishOrder = []string{"tiktok", "reels"}

// publishTargets 把营销平台映射成 Upload-Post 的平台名。国内平台（抖音、小红书、淘宝天猫）和通用不在 Upload-Post 的覆盖范围。
var publishTargets = map[string]string{"tiktok": "tiktok", "reels": "instagram"}

// publishPlatforms 返回可以发布的营销平台；没配置发布时为空切片。
func (s *MarketingService) publishPlatforms() []string {
	if s.publish == nil {
		return []string{}
	}
	return append([]string(nil), publishOrder...)
}

// PublishTake 把脚本的一条成片发布到轮次设置的平台（TikTok / Instagram Reels），走 Upload-Post。
// 只在用户确认后由接口调用，出片结束时不会自动发布。没配置 68019；平台不支持 68020；成片不属于这份脚本、
// 没成功或没有视频 68021；Upload-Post 明确拒绝 68022（Msg 带对方的原因），套餐上限 68023；
// 结果不确定（对方 5xx、断网）时返回 status=unknown，由前端提示不要重复发布。
func (s *MarketingService) PublishTake(ctx context.Context, userID, scriptID uint64, req *model.PublishMarketingTakeReq) (*model.MarketingPublishView, error) {
	// 1. 没配置 Upload-Post 就没有发布能力；文案去掉首尾空白后不能为空
	if s.publish == nil {
		return nil, errcode.ErrMarketingPublishOff
	}
	caption := strings.TrimSpace(req.Caption)
	if caption == "" {
		return nil, errcode.ErrInvalidParams.WithMsg("文案不能为空")
	}
	// 2. 读脚本（按用户隔离），平台以轮次设置为准
	c, err := s.loadScript(ctx, userID, scriptID)
	if err != nil {
		return nil, err
	}
	target, ok := publishTargets[c.st.Platform]
	if !ok {
		return nil, errcode.ErrMarketingPublishPlatform
	}
	// 3. 成片必须是这份脚本自己的、已成功、带视频素材
	assetID, err := s.publishableTake(ctx, c.sc, req.TaskID)
	if err != nil {
		return nil, err
	}
	f, err := s.assets.Open(ctx, userID, assetID)
	if errors.Is(err, provider.ErrAssetNotFound) {
		return nil, errcode.ErrMarketingPublishTake
	}
	if err != nil {
		return nil, err
	}
	defer f.Body.Close()
	// 4. 对象存储有公网地址时让 Upload-Post 自己拉，不占本服务的带宽和请求时长；本地磁盘就上传文件
	video := uploadpost.Video{FileName: f.Asset.FileName, Body: f.Body}
	if f.Remote && f.URL != "" {
		video = uploadpost.Video{URL: f.URL}
	}
	// 5. request_id 由用户、成片、平台、文案和前端的幂等键算出：同一次点击的重试算出同一个值，Upload-Post 据此去重，不会发出两条。
	//    营销成片都是视频模型生成的，按平台规则标注为 AI 生成内容
	requestID := uploadpost.RequestID(strconv.FormatUint(userID, 10), strconv.FormatUint(req.TaskID, 10), target, caption, req.IdempotencyKey)
	res, err := s.publish.Publish(ctx, &uploadpost.Request{RequestID: requestID, User: s.pubUser, Platforms: []string{target},
		Title: caption, Video: video, AIGenerated: true})
	// 6. 错误转换：对方明确拒绝（没有发出去）→ 68023 套餐上限 / 68022 带原因；其余错误原样返回
	var rej *uploadpost.RejectedError
	if errors.As(err, &rej) {
		if rej.LimitReached() {
			return nil, errcode.ErrMarketingPublishLimit.WithMsg(errcode.ErrMarketingPublishLimit.Msg + "：" + rej.Message)
		}
		return nil, errcode.ErrMarketingPublishRejected.WithMsg(errcode.ErrMarketingPublishRejected.Msg + "：" + rej.Message)
	}
	if err != nil {
		return nil, err
	}
	return publishView(res, c.st.Platform), nil
}

// PublishStatus 查询一次发布的状态。发布用的是站点共用的 Upload-Post 账号，接口只对管理员开放，所以不按用户隔离。
// 平台不支持 68020；查询失败时返回 status=unknown，不当成发布失败。
func (s *MarketingService) PublishStatus(ctx context.Context, requestID, platform string) (*model.MarketingPublishView, error) {
	if s.publish == nil {
		return nil, errcode.ErrMarketingPublishOff
	}
	target, ok := publishTargets[platform]
	if !ok {
		return nil, errcode.ErrMarketingPublishPlatform
	}
	res, err := s.publish.Status(ctx, requestID, "", target)
	if err != nil {
		// 查不到状态不等于发布失败（Upload-Post 暂时不可用、请求还没登记），照实返回「未知」
		res = &uploadpost.Result{RequestID: requestID, Status: uploadpost.StatusUnknown, Message: uploadpost.UnknownMessage}
	}
	return publishView(res, platform), nil
}

// publishableTake 在脚本的出片任务里找 taskID：必须已成功并带视频素材，返回视频素材 id；否则 68021。
func (s *MarketingService) publishableTake(ctx context.Context, sc *model.MarketingScript, taskID uint64) (uint64, error) {
	tasks, err := s.repo.ScriptTasks(ctx, sc.UserID, []string{marketingNode(sc.ID)})
	if err != nil {
		return 0, err
	}
	for i := range tasks {
		if tasks[i].ID != taskID || tasks[i].Status != model.TaskSucceeded {
			continue
		}
		for _, o := range taskView(&tasks[i]).Outputs {
			if o.MediaType == model.KindVideo && o.AssetID != 0 {
				return o.AssetID, nil
			}
		}
	}
	return 0, errcode.ErrMarketingPublishTake
}

// publishView 把发布结果转成接口视图。
func publishView(res *uploadpost.Result, platform string) *model.MarketingPublishView {
	return &model.MarketingPublishView{RequestID: res.RequestID, Platform: platform, Status: res.Status, Message: res.Message, PostURL: res.PostURL}
}
