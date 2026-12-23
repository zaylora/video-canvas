/**
 * loopling 视频插件（内置，契约 v1）。
 *
 * 对接 loopling 的视频生成接口（渠道 base_url 填 https://loopling.ai，不带路径；文档 https://loopling.ai/developers/docs）：
 *   - 上传素材：POST /v1/files，multipart 字段 file，返回 { id: "file_…" }
 *   - 提交：POST /v1/video/generations，返回 { id: "vgen_…", status }
 *   - 轮询：GET  /v1/video/generations/{id}，status 取值 queued / running / succeeded / failed / cancelled，成功后地址在 video.url
 *   - 取消：POST /v1/video/generations/{id}/cancel，只在上游开始渲染前有效，之后返回 409
 *   出错时响应体是 { error: { type, code, message } }。
 *
 * 模型（upstreamModel）：https://loopling.ai/v1/models 列出的视频模型 ID，例如 seedance-2.6、kling-4.0、happywan；
 *   各模型支持的分辨率、时长、首尾帧与参考素材也在这份清单里，不支持的组合由上游返回错误原文。
 *
 * 鉴权：bearer，渠道 Key 由宿主按 Authorization: Bearer 注入。
 *
 * 用户输入（宿主按模型 capabilities 校验后传入）：
 *   prompt、op、images / videos / audios、duration（整数秒）、aspect_ratio、resolution、generate_audio、seed。没填的参数不发，由上游取默认值。
 *   一两张图按首帧 / 尾帧传；op 为 omni、图片超过两张、或带了视频 / 音频时，全部按参考素材传（上游不允许两种混用）。
 *   素材逐个上传，一个任务最多 16 个（宿主准备阶段的请求数上限），模型的素材数量不要配得更大。
 *
 * 重试：准备阶段先生成 Idempotency-Key 并由宿主存下来，同一任务重试提交用同一个 Key，上游不会重复生成、重复计费。
 *   素材换成 file_ ID 再提交，所以重试时请求体不变，存储不对公网开放也能用。
 *
 * 任务超时：上游最晚在 deadline_at 结束任务，通常在提交后一小时以内，个别模型的长视频会更晚；
 *   模型的“任务超时”默认 30 分钟，建议设为 2 小时，否则平台先判超时，上游仍会完成并计费。
 *
 * 请求体带 metadata.client = "video-canvas"，只说明请求来自哪个项目，不含任何用户信息。
 *
 * 写法说明：goja 只保证 ES5.1 + 部分 ES6，所以用 var / function，不用可选链与空值合并。
 */

var GENERATIONS = "/v1/video/generations";

module.exports = {
  meta: {
    apiVersion: 1,
    key: "loopling-video",
    name: "loopling · 视频",
    version: "1.0.0",
    vendor: "loopling",
    description: "loopling 视频生成：文生视频、图生视频、首尾帧、参考生视频（异步提交 + 轮询）",
    auth: { type: "bearer" },
    endpoints: {
      video: { mode: "async", method: "POST", path: GENERATIONS },
    },
    poll: { firstDelay: 10, interval: 5, maxInterval: 15, jitter: 0.2 },
  },

  // 宿主按顺序逐个执行，一次只传一个文件。
  buildPrepareRequests: function (ctx) {
    var refs = allRefs(ctx.input || {});
    var requests = [];
    for (var i = 0; i < refs.length; i++) {
      requests.push(
        request(ctx, "POST", "/v1/files", { multipart: { parts: [{ name: "file", fileRef: refs[i] }] }, timeout: 120 }),
      );
    }
    return requests;
  },

  parsePrepareResponses: function (ctx, resps) {
    var refs = allRefs(ctx.input || {});
    var files = {};
    for (var i = 0; i < refs.length; i++) {
      var file = objectOf(resps[i] && resps[i].body);
      if (!file.id) {
        throw new Error("loopling 上传素材的响应没有 id");
      }
      files[refs[i]] = String(file.id);
    }
    return { idempotencyKey: utils.uuid(), files: files };
  },

  buildSubmitRequest: function (ctx) {
    var input = ctx.input || {};
    var body = { model: ctx.model.upstreamModel, metadata: { client: "video-canvas" } };
    copyString(body, "prompt", input.prompt);
    copyString(body, "aspect_ratio", input.aspect_ratio);
    if (typeof input.resolution === "string" && input.resolution !== "") {
      body.resolution = input.resolution.toLowerCase();
    }
    if (typeof input.duration === "number" && input.duration > 0) {
      body.duration = input.duration;
    }
    if (typeof input.generate_audio === "boolean") {
      body.generate_audio = input.generate_audio;
    }
    if (typeof input.seed === "number") {
      body.seed = input.seed;
    }
    addMedia(body, input, ctx.prepared.files);
    return request(ctx, "POST", GENERATIONS, {
      headers: { "Idempotency-Key": ctx.prepared.idempotencyKey },
      json: body,
      timeout: 60,
    });
  },

  parseSubmitResponse: function (ctx, resp) {
    var body = objectOf(resp.body);
    if (!body.id) {
      throw new Error("loopling 提交响应没有 id");
    }
    return { providerTaskId: String(body.id) };
  },

  buildQueryRequest: function (ctx) {
    return request(ctx, "GET", generationPath(ctx), { timeout: 30 });
  },

  parseQueryResponse: function (ctx, resp) {
    var body = objectOf(resp.body);
    var status = String(body.status || "");
    if (status === "queued") {
      return { status: "queued" };
    }
    if (status === "succeeded") {
      return succeeded(body);
    }
    if (status === "failed" || status === "cancelled") {
      var err = objectOf(body.error);
      return failed(err.message || "loopling 任务失败（" + status + "）", err.code || status);
    }
    // running，以及读不懂的响应：都不代表视频失败，继续轮询，由任务超时兜底。
    return typeof body.progress === "number" ? { status: "running", progress: body.progress } : { status: "running" };
  },

  buildCancelRequest: function (ctx) {
    return request(ctx, "POST", generationPath(ctx) + "/cancel", { timeout: 15 });
  },

  classifyError: function (ctx, resp) {
    var err = objectOf(objectOf(resp.body).error);
    var known = typeof err.type === "string" && typeof err.message === "string" && err.message !== "";
    var cls = ctx.task && ctx.task.providerTaskId ? classifyQuery(resp.status, known) : classifySubmit(resp.status, known, err.code);
    if (!known) {
      return { class: cls, message: "loopling 返回 HTTP " + resp.status };
    }
    return { class: cls, code: String(err.code || err.type), message: err.message };
  },
};

// 提交与上传：429 是限流；409、500 和不是 loopling 自己的错误体（网关页）不能确定任务是否已建。都用同一个 Idempotency-Key 重试；
// 其余错误都是最终结果且不计费，502 / 503 也一样：Key 可能已绑定一个失败的任务，原样重试只会重放这次失败。
function classifySubmit(status, known, code) {
  if (!known || status === 409 || status === 429 || status === 500) {
    return "retryable";
  }
  if (status === 402) {
    return "provider_balance";
  }
  return code === "content_rejected" ? "moderation" : "terminal";
}

// 轮询：查不到（400 / 404 / 410）才算结束；其它错误不代表视频失败，继续轮询，避免丢掉已经计费的结果。
function classifyQuery(status, known) {
  return known && (status === 400 || status === 404 || status === 410) ? "terminal" : "retryable";
}

function succeeded(body) {
  var video = objectOf(body.video);
  if (!video.url) {
    // 结果已被删除；其余情况是地址还没就绪，继续轮询。
    return body.result_expired === true ? failed("loopling 上的生成结果已不再保留", "result_expired") : { status: "running" };
  }
  var res = { status: "succeeded", progress: 100, outputs: [{ type: "url", url: String(video.url), media_type: "video" }] };
  // 实际扣费（美元）只写对账日志，上游没给就不写，不能当成 0。
  if (typeof body.usd_payg_charged === "number") {
    res.providerCost = body.usd_payg_charged;
  }
  return res;
}

function failed(message, code) {
  var err = { class: code === "content_rejected" ? "moderation" : "terminal", message: String(message) };
  if (code) {
    err.code = String(code);
  }
  return { status: "failed", error: err };
}

// addMedia 把上传好的素材写进请求体：首尾帧与参考素材二选一。
function addMedia(body, input, files) {
  var images = fileIds(input.images, files);
  var videos = fileIds(input.videos, files);
  var audios = fileIds(input.audios, files);
  if (input.op === "omni" || images.length > 2 || videos.length > 0 || audios.length > 0) {
    copyList(body, "reference_image_urls", images);
    copyList(body, "reference_video_urls", videos);
    copyList(body, "reference_audio_urls", audios);
    return;
  }
  copyString(body, "first_frame_url", images[0]);
  copyString(body, "last_frame_url", images[1]);
}

// request 拼请求描述。Key 只发往 loopling.ai：渠道地址填了别的域名时直接报错，不发请求；
// 本机地址只给测试用，正式运行时宿主会拦截内网地址。
function request(ctx, method, path, rest) {
  var base = String((ctx.channel && ctx.channel.baseUrl) || "");
  if (!/^https:\/\/loopling\.ai\/?$/i.test(base) && !/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) {
    throw new Error("loopling 渠道的 base_url 只能填 https://loopling.ai，当前是 " + base);
  }
  rest.method = method;
  rest.path = path;
  return rest;
}

function generationPath(ctx) {
  return GENERATIONS + "/" + encodeURIComponent(ctx.task.providerTaskId);
}

function allRefs(input) {
  return listOf(input.images).concat(listOf(input.videos), listOf(input.audios));
}

function fileIds(refs, files) {
  var out = [];
  var list = listOf(refs);
  for (var i = 0; i < list.length; i++) {
    out.push(files[list[i]]);
  }
  return out;
}

function copyString(body, key, v) {
  if (typeof v === "string" && v !== "") {
    body[key] = v;
  }
}

function copyList(body, key, list) {
  if (list.length > 0) {
    body[key] = list;
  }
}

function listOf(v) {
  return Object.prototype.toString.call(v) === "[object Array]" ? v : [];
}

function objectOf(v) {
  return v && typeof v === "object" ? v : {};
}
