import { toast } from "sonner";

import { buildIntentBody, planUpload, sendDirect } from "@/utils/asset/direct-upload";
import { ApiError, showApiError } from "@/utils/requests/request";
import service from "@/utils/requests/service";
import type {
  AssetDto,
  AssetReferenceDto,
  AssetReferenceListDto,
  BackendAssetDto,
  BackendAssetReferenceDto,
  BackendAssetReferenceListDto,
  BackendAudioAvailabilityDto,
  DeleteAssetOptions,
  UploadIntent,
  UploadOptions,
} from "./type";

/** 后端用 0 表示「没有这个维度」（比如图片没有时长），前端统一成 null */
const positiveOrNull = (value: number | null | undefined) =>
  typeof value === "number" && value > 0 ? value : null;

/** 后端 AssetView（snake_case、数字 id）适配成前端 AssetDto；同时兼容 camelCase 响应 */
export const mapAsset = (raw: BackendAssetDto): AssetDto => ({
  id: String(raw.id),
  url: raw.url,
  kind: raw.kind,
  mimeType: raw.mime_type ?? raw.mimeType ?? "",
  byteSize: raw.byte_size ?? raw.byteSize ?? 0,
  width: positiveOrNull(raw.width),
  height: positiveOrNull(raw.height),
  durationMs: positiveOrNull(raw.duration_ms ?? raw.durationMs),
  fileName: raw.file_name ?? raw.fileName ?? null,
  ...(raw.source !== undefined && raw.source !== null ? { source: raw.source } : {}),
  thumbnailUrl: raw.thumbnail_url ?? "",
  voiceAge: raw.voice_age ?? "",
  voiceGender: raw.voice_gender ?? "",
  voiceLang: raw.voice_lang ?? "",
});

const mapAssetReference = (raw: BackendAssetReferenceDto): AssetReferenceDto => {
  const canvasTitle = raw.canvas_title ?? raw.canvasTitle ?? undefined;
  const nodeId = raw.node_id ?? raw.nodeId ?? undefined;
  const nodeName = raw.node_name ?? raw.nodeName ?? undefined;
  const episodeNumber = raw.episode_number ?? raw.episodeNumber ?? undefined;
  const shotNumber = raw.shot_number ?? raw.shotNumber ?? undefined;
  const startTime = raw.start_time ?? raw.startTime ?? undefined;
  const endTime = raw.end_time ?? raw.endTime ?? undefined;
  const location =
    raw.location?.trim() ||
    [
      canvasTitle,
      episodeNumber ? `第 ${episodeNumber} 集` : undefined,
      shotNumber ? `镜头 ${shotNumber}` : undefined,
      startTime && endTime ? `${startTime}–${endTime}` : undefined,
      nodeId ? `节点 ${nodeId}` : nodeName,
    ]
      .filter((part): part is string => Boolean(part))
      .join(" · ");
  return {
    type: raw.type?.trim() || raw.reference_type?.trim() || raw.referenceType?.trim() || "other",
    title: raw.title?.trim() || nodeName?.trim() || "引用位置",
    location,
    ...(canvasTitle ? { canvasTitle } : {}),
    ...(nodeId ? { nodeId } : {}),
    ...(episodeNumber !== undefined ? { episodeNumber } : {}),
    ...(shotNumber !== undefined ? { shotNumber } : {}),
    ...(startTime ? { startTime } : {}),
    ...(endTime ? { endTime } : {}),
  };
};

/** 直传失败降级到中转时的提示；固定 id，同一时间只会出现一条 */
const FALLBACK_TOAST_ID = "asset-direct-fallback";

/**
 * 后端中转上传：文件交给后端，由后端写入默认存储
 * @param file 待上传的文件
 * @param options 进度回调与中止信号
 * @param path 中转地址；带直传意图时复用原预留和目标存储
 */
const uploadViaProxy = async (
  file: File,
  options: UploadOptions,
  path = "/assets",
): Promise<AssetDto> => {
  const { onProgress, signal } = options;
  const formData = new FormData();
  formData.append("file", file);
  return mapAsset(
    await service.upload<BackendAssetDto>(path, formData, {
      signal,
      onUploadProgress: (event) => {
        if (onProgress && event.total) onProgress(Math.floor((event.loaded / event.total) * 100));
      },
    }),
  );
};

export const uploadCanvasAsset = (
  canvasId: string,
  epoch: string | number,
  file: File,
  options: UploadOptions = {},
) =>
  uploadViaProxy(
    file,
    options,
    `/canvas/${encodeURIComponent(canvasId)}/collaboration/media/uploads?epoch=${epoch}`,
  );

/**
 * 申请上传方式。申请失败不算上传失败（后端旧版本没有这个接口、存储暂不可用等），
 * 返回 null 让调用方走中转；因为失败后还有退路，所以不弹全局错误提示。
 * @param file 待上传的文件
 * @param signal 中止信号
 */
const requestUploadIntent = async (
  file: File,
  signal?: AbortSignal,
): Promise<UploadIntent | null> => {
  const body = buildIntentBody(file);
  if (!body) return null;
  try {
    return await service.post<UploadIntent>("/assets/upload-intents", body, {
      silent: true,
      signal,
    });
  } catch (error) {
    if (error instanceof ApiError && error.code === 40018) {
      showApiError(error);
      throw error;
    }
    return null;
  }
};

/**
 * 上传素材文件。
 * 先申请上传方式：默认存储开启了浏览器直传就直传到对象存储，再登记成素材；
 * 其余情况（没开直传、申请失败、文件类型为空）走后端中转。直传失败（CORS 未配置、断网等）
 * 会自动降级到中转并提示一次，调用方无感。登记失败（类型不合法、超限）是真错误，不降级。
 * 带了中止信号时，取消会让它抛出 AbortError / CanceledError，取消不算失败、不降级；
 * 降级到中转后进度会从 0 重新开始。
 * @param file 待上传的文件
 * @param options 进度回调与中止信号，都可不传
 * @returns 上传后的素材信息
 */
export const uploadAsset = async (file: File, options: UploadOptions = {}): Promise<AssetDto> => {
  const { signal } = options;
  const intent = await requestUploadIntent(file, signal);
  const plan = planUpload(intent, file);
  if (plan.intentId === undefined) return uploadViaProxy(file, options);

  const cancelDirect = () =>
    service
      .post<void>(`/assets/upload-intents/${plan.intentId}/cancel`, undefined, { silent: true })
      .catch(() => undefined);
  const reuseViaProxy = () =>
    uploadViaProxy(file, options, `/assets/upload-intents/${plan.intentId}/proxy`).catch(
      (error: unknown) => {
        void cancelDirect();
        throw error;
      },
    );
  if (plan.kind === "proxy") return reuseViaProxy();

  let uploaded: boolean;
  try {
    uploaded = await sendDirect(plan.request, options);
  } catch (error) {
    void cancelDirect();
    throw error;
  }
  if (!uploaded) {
    toast.info("直传失败，已改用服务器中转", { id: FALLBACK_TOAST_ID });
    if (intent?.proxy_supported) {
      return reuseViaProxy();
    }
    void cancelDirect();
    return uploadViaProxy(file, options);
  }
  return mapAsset(
    await service.post<BackendAssetDto>(
      `/assets/upload-intents/${plan.intentId}/complete`,
      undefined,
      {
        signal,
      },
    ),
  );
};

/**
 * 获取素材信息（地址、尺寸、文件名）。「重新编辑」还原参考图缩略图时用，素材已被清理等失败不弹提示，
 * 调用方自己决定怎么显示。
 * @param id 素材 ID
 * @returns 素材信息
 */
export const getAsset = async (id: string | number): Promise<AssetDto> =>
  mapAsset(await service.get<BackendAssetDto>(`/assets/${id}`, undefined, { silent: true }));

/**
 * 把后端资产引用查询响应映射成前端的快照结构。
 * @param raw 后端资产引用查询响应；旧版本可能为空或缺少确认令牌
 * @returns 引用位置与确认令牌
 */
export const mapAssetReferences = (
  raw: BackendAssetReferenceListDto | null | undefined,
): AssetReferenceListDto => ({
  items: (raw?.items ?? []).map(mapAssetReference),
  confirmationToken: raw?.confirmation_token ?? raw?.confirmationToken ?? "",
});

/**
 * 查询资产被哪些角色卡、音频节点或镜头位置引用，并取得对应的删除确认令牌。
 * @param id 素材 ID
 * @returns 引用位置与确认令牌
 */
export const getAssetReferences = async (id: string): Promise<AssetReferenceListDto> =>
  mapAssetReferences(await service.get<BackendAssetReferenceListDto>(`/assets/${id}/references`));

/** 查询当前用户当前画布里引用的音色是否仍可读，返回不可用素材 ID。 */
export const getUnavailableAudioAssetIds = async (ids: readonly string[]): Promise<Set<string>> => {
  const unique = [...new Set(ids.filter((id) => /^[1-9]\d*$/.test(id)).map(Number))].filter(
    Number.isSafeInteger,
  );
  const batches: number[][] = [];
  for (let offset = 0; offset < unique.length; offset += 200) {
    batches.push(unique.slice(offset, offset + 200));
  }
  const responses = await Promise.all(
    batches.map((asset_ids) =>
      service.post<BackendAudioAvailabilityDto>(
        "/assets/audio-availability",
        { asset_ids },
        { silent: true },
      ),
    ),
  );
  return new Set(
    responses.flatMap((response) =>
      (response.unavailable_ids ?? response.unavailableIds ?? []).map(String),
    ),
  );
};

/**
 * 永久删除一个资产；确认令牌由引用查询接口签发，没有引用时为空串。
 * @param id 素材 ID
 * @param options 删除确认令牌与全局错误提示选项
 */
export const deleteAsset = async (id: string, options: DeleteAssetOptions = {}): Promise<void> => {
  await service.request<void>({
    url: `/assets/${id}`,
    method: "delete",
    params: { confirmation_token: options.confirmationToken ?? "" },
    ...(options.silent ? { silent: true } : {}),
  });
};
