/**
 * HaryAI 视频插件（内置，契约 v1）。
 *
 * 对接 HaryAI 的视频生成接口（渠道 base_url 填 https://api.haryai.com，不带路径；文档 https://haryai.com/zh/docs/video）：
 *   - 提交：POST /api/v3/contents/generations/tasks，请求体是方舟格式 { model, content[], resolution, ratio, duration }，返回 { id }
 *   - 轮询：GET  /api/v3/contents/generations/tasks/{id}，status 取值 queued / running / succeeded / failed，成功后地址在 content.video_url（24 小时有效，下载不需要 Key）
 *   出错时响应体是 { error: { code, message } }，可灵模型余额不足时是 { code, message }。
 *
 * 模型（upstreamModel）：后台“拉取模型”列出的 Seedance 与可灵视频模型 ID，例如 doubao-seedance-2-6-261215、kling-4.5-preview-cn。
 *   HappyWan 和 Wan 3.0 用的是百炼格式，不走本插件。
 *
 * 鉴权：bearer，渠道 Key 由宿主按 Authorization: Bearer 注入。
 *
 * 用户输入（宿主按模型 capabilities 校验后传入）：
 *   prompt、op、images / videos / audios、duration（整数秒）、aspect_ratio、resolution、generate_audio。没填的参数不发，由上游取默认值。
 *   一两张图按首帧 / 尾帧传，画幅跟随首帧；op 为 omni、图片超过两张、或带了视频 / 音频时，全部按参考素材传。可灵只支持首帧 / 尾帧。
 *   时长要配默认值：不传 duration 时，上游先按该模型的最长时长冻结余额。
 *
 * 重试：接口没有幂等键，所以提交时遇到不能确定任务是否已建的错误（网关页、500 等）直接失败，不自动重提，避免重复生成、重复计费。
 *
 * 写法说明：goja 只保证 ES5.1 + 部分 ES6，所以用 var / function，不用可选链与空值合并。
 */

var TASKS = "/api/v3/contents/generations/tasks";

module.exports = {
  meta: {
    apiVersion: 1,
    key: "haryai-video",
    name: "HaryAI · 视频",
    version: "1.0.0",
    vendor: "haryai",
    description: "HaryAI 视频生成：文生视频、图生视频、首尾帧、参考生视频（异步提交 + 轮询）",
    auth: { type: "bearer" },
    channelSettings: {
      as: {
        type: "enum",
        label: "素材传输格式",
        description: "图片和音频默认使用存储 URL；存储不对公网开放时选 dataUrl。视频始终使用存储 URL。",
        options: ["url", "dataUrl"],
        required: true,
        default: "url",
      },
    },
    endpoints: {
      video: { mode: "async", method: "POST", path: TASKS },
    },
    poll: { firstDelay: 15, interval: 10, maxInterval: 20, jitter: 0.2 },
  },

  buildSubmitRequest: function (ctx) {
    var input = ctx.input || {};
    var media = mediaItems(input, (ctx.channel.settings || {}).as || "url");
    var content = [];
    if (typeof input.prompt === "string" && input.prompt !== "") {
      content.push({ type: "text", text: input.prompt });
    }
    var body = { model: ctx.model.upstreamModel, content: content.concat(media.items) };
    if (typeof input.resolution === "string" && input.resolution !== "") {
      body.resolution = input.resolution.toLowerCase();
    }
    if (media.frames) {
      body.ratio = "adaptive";
    } else if (typeof input.aspect_ratio === "string" && input.aspect_ratio !== "") {
      body.ratio = input.aspect_ratio === "auto" ? "adaptive" : input.aspect_ratio;
    }
    if (typeof input.duration === "number") {
      body.duration = input.duration;
    }
    if (typeof input.generate_audio === "boolean") {
      body.generate_audio = input.generate_audio;
    }
    return { method: "POST", path: TASKS, json: body, timeout: 60 };
  },

  parseSubmitResponse: function (ctx, resp) {
    var body = objectOf(resp.body);
    if (!body.id) {
      throw new Error("HaryAI 提交响应没有 id");
    }
    return { providerTaskId: String(body.id) };
  },

  buildQueryRequest: function (ctx) {
    return { method: "GET", path: TASKS + "/" + encodeURIComponent(ctx.task.providerTaskId), timeout: 30 };
  },

  parseQueryResponse: function (ctx, resp) {
    var body = objectOf(resp.body);
    if (body.status === "queued") {
      return { status: "queued" };
    }
    if (body.status === "succeeded") {
      var url = objectOf(body.content).video_url;
      if (!url) {
        return failed("HaryAI 返回成功，但没有视频地址", "");
      }
      return { status: "succeeded", progress: 100, outputs: [{ type: "url", url: String(url), media_type: "video", mime: "video/mp4" }] };
    }
    if (body.status === "failed") {
      var err = objectOf(body.error);
      return failed(err.message || "HaryAI 任务失败", err.code);
    }
    // running，以及读不懂的响应：都不代表视频失败，继续轮询，由任务超时兜底。
    return { status: "running" };
  },

  classifyError: function (ctx, resp) {
    var body = objectOf(resp.body);
    var err = body.error ? objectOf(body.error) : body;
    var known = typeof err.message === "string" && err.message !== "";
    var code = known && err.code ? String(err.code) : "";
    var querying = !!(ctx.task && ctx.task.providerTaskId);
    var out = {
      class: querying ? classifyQuery(resp.status, known) : classifySubmit(resp.status, known, code + " " + err.message),
      message: known ? err.message : "HaryAI 返回 HTTP " + resp.status,
    };
    if (code) {
      out.code = code;
    }
    return out;
  },
};

// 提交：429 和带错误说明的 503 是明确没有建任务，可以重试；其余 5xx 不能确定任务是否已建，不重提。
function classifySubmit(status, known, text) {
  if (status === 402) {
    return "provider_balance";
  }
  if (status === 429 || (status === 503 && known)) {
    return "retryable";
  }
  return isModeration(text) ? "moderation" : "terminal";
}

// 轮询：明确回答查不到（400 / 404）才算结束；其它错误不代表视频失败，继续轮询，避免丢掉已经计费的结果。
function classifyQuery(status, known) {
  return known && (status === 400 || status === 404) ? "terminal" : "retryable";
}

function isModeration(text) {
  return /sensitive|moderation|content[ _-]?policy|违规|审核|敏感/i.test(text);
}

function failed(message, code) {
  var err = { class: isModeration((code || "") + " " + message) ? "moderation" : "terminal", message: String(message) };
  if (code) {
    err.code = String(code);
  }
  return { status: "failed", error: err };
}

// mediaItems 把素材写成 content 里的条目：首尾帧与参考素材二选一。
function mediaItems(input, as) {
  var images = listOf(input.images);
  var videos = listOf(input.videos);
  var audios = listOf(input.audios);
  var frames = input.op !== "omni" && images.length > 0 && images.length <= 2 && videos.length === 0 && audios.length === 0;
  var items = [];
  var i;
  for (i = 0; i < images.length; i++) {
    var role = !frames ? "reference_image" : i === 0 ? "first_frame" : "last_frame";
    items.push({ type: "image_url", image_url: { url: { __fileRef: images[i], as: as } }, role: role });
  }
  for (i = 0; i < videos.length; i++) {
    items.push({ type: "video_url", video_url: { url: { __fileRef: videos[i], as: "url" } }, role: "reference_video" });
  }
  for (i = 0; i < audios.length; i++) {
    items.push({ type: "audio_url", audio_url: { url: { __fileRef: audios[i], as: as } }, role: "reference_audio" });
  }
  return { frames: frames, items: items };
}

function listOf(v) {
  return Object.prototype.toString.call(v) === "[object Array]" ? v : [];
}

function objectOf(v) {
  return v && typeof v === "object" ? v : {};
}
