/** 删除素材的确认与错误提示选项。 */
export interface DeleteAssetOptions {
  /** 资产引用快照对应的确认令牌；没有引用时可以是空串。 */
  confirmationToken?: string;
  /** 由调用方处理错误，不触发全局 toast。 */
  silent?: boolean;
}

/** 批量查询音色可用性的响应。 */
export interface BackendAudioAvailabilityDto {
  unavailable_ids?: Array<number | string> | null;
  unavailableIds?: Array<number | string> | null;
}

/** 后端资产引用位置，优先使用明确的位置描述并兼容 snake_case / camelCase 响应。 */
export interface BackendAssetReferenceDto {
  /** 引用类别，如 character、audio_node 或 shot。 */
  type?: string | null;
  /** 引用类别的 snake_case 字段。 */
  reference_type?: string | null;
  /** 引用类别的 camelCase 兼容字段。 */
  referenceType?: string | null;
  /** 位置标题。 */
  title?: string | null;
  /** 角色或音频节点名称。 */
  node_name?: string | null;
  /** 节点名称的 camelCase 兼容字段。 */
  nodeName?: string | null;
  /** 人类可读的完整引用位置。 */
  location?: string | null;
  /** 所属画布标题。 */
  canvas_title?: string | null;
  /** 画布标题的 camelCase 兼容字段。 */
  canvasTitle?: string | null;
  /** 引用所在的节点 ID。 */
  node_id?: string | null;
  /** 节点 ID 的 camelCase 兼容字段。 */
  nodeId?: string | null;
  /** 集号。 */
  episode_number?: number | null;
  /** 集号的 camelCase 兼容字段。 */
  episodeNumber?: number | null;
  /** 镜头号。 */
  shot_number?: string | number | null;
  /** 镜头号的 camelCase 兼容字段。 */
  shotNumber?: string | number | null;
  /** 引用片段的开始时间。 */
  start_time?: string | null;
  /** 开始时间的 camelCase 兼容字段。 */
  startTime?: string | null;
  /** 引用片段的结束时间。 */
  end_time?: string | null;
  /** 结束时间的 camelCase 兼容字段。 */
  endTime?: string | null;
}

/** 后端资产引用查询响应，兼容新旧版本的字段命名。 */
export interface BackendAssetReferenceListDto {
  /** 当前仍有效的引用位置；旧响应可能省略或返回 null。 */
  items?: BackendAssetReferenceDto[] | null;
  /** 当前引用快照的确认令牌；没有引用时为空串或 null。 */
  confirmation_token?: string | null;
  /** 确认令牌的 camelCase 兼容字段。 */
  confirmationToken?: string | null;
}

/** 前端使用的资产引用查询响应。 */
export interface AssetReferenceListDto {
  /** 当前仍有效的引用位置。 */
  items: AssetReferenceDto[];
  /** 当前引用快照的确认令牌；没有引用时为空串。 */
  confirmationToken: string;
}

/** 前端使用的资产引用位置。 */
export interface AssetReferenceDto {
  /** 引用类别。 */
  type: string;
  /** 位置标题。 */
  title: string;
  /** 人类可读的完整引用位置。 */
  location: string;
  /** 所属画布标题。 */
  canvasTitle?: string;
  /** 引用所在的节点 ID。 */
  nodeId?: string;
  /** 集号。 */
  episodeNumber?: number;
  /** 镜头号。 */
  shotNumber?: string | number;
  /** 引用片段的开始时间。 */
  startTime?: string;
  /** 引用片段的结束时间。 */
  endTime?: string;
}

/** 前端使用的素材信息（camelCase，id 为字符串） */
export interface AssetDto {
  /** 素材 ID */
  id: string;
  /** 素材访问地址 */
  url: string;
  /** 素材来源；旧响应没有该字段时为空。 */
  source?: string;
  /** 素材类型 */
  kind: "image" | "video" | "audio";
  /** MIME 类型 */
  mimeType: string;
  /** 文件大小（字节） */
  byteSize: number;
  /** 宽度（像素），没有该维度时为 null */
  width: number | null;
  /** 高度（像素），没有该维度时为 null */
  height: number | null;
  /** 时长（毫秒），图片等没有时长时为 null */
  durationMs: number | null;
  /** 原始文件名 */
  fileName: string | null;
  /** 缩略图地址；音色库有，普通素材为空串 */
  thumbnailUrl?: string;
  /** 公开音色的年龄段：child / teen / young / middle / older；普通素材为空串 */
  voiceAge?: string;
  /** 公开音色的性别：male / female；普通素材为空串 */
  voiceGender?: string;
  /** 公开音色的语言：zh（中文）/ en（英文）；普通素材为空串 */
  voiceLang?: string;
}

/** 后端 POST /assets 的原始响应（AssetView，snake_case，id 为数字） */
export interface BackendAssetDto {
  /** 素材 ID */
  id: number | string;
  /** 素材类型 */
  kind: "image" | "video" | "audio";
  /** 素材访问地址 */
  url: string;
  /** 素材来源；旧响应可能省略该字段。 */
  source?: string | null;
  /** MIME 类型 */
  mime_type?: string | null;
  /** 文件大小（字节） */
  byte_size?: number | null;
  /** 宽度（像素），0 表示没有该维度 */
  width?: number | null;
  /** 高度（像素），0 表示没有该维度 */
  height?: number | null;
  /** 时长（毫秒），0 表示没有该维度 */
  duration_ms?: number | null;
  /** 原始文件名 */
  file_name?: string | null;
  /** 缩略图地址（音色库） */
  thumbnail_url?: string | null;
  /** 公开音色的年龄段（child / teen / young / middle / older） */
  voice_age?: string | null;
  /** 公开音色的性别（male / female） */
  voice_gender?: string | null;
  /** 公开音色的语言（zh / en） */
  voice_lang?: string | null;
  // 兼容早先前端期望的 camelCase 形态
  /** MIME 类型（camelCase 兼容字段） */
  mimeType?: string | null;
  /** 文件大小（camelCase 兼容字段） */
  byteSize?: number | null;
  /** 时长（camelCase 兼容字段） */
  durationMs?: number | null;
  /** 原始文件名（camelCase 兼容字段） */
  fileName?: string | null;
}

/** POST /assets/upload-intents 的请求体：申请上传方式 */
export type UploadIntentBody = {
  /** 原始文件名，只用于展示 */
  file_name: string;
  /** 文件大小（字节），直传时会被签进地址或用来复核 */
  size: number;
  /** 文件的 MIME 类型，必须在后端白名单内 */
  mime_type: string;
};

/** POST /assets/upload-intents 的响应 */
export type UploadIntent = {
  /** proxy 表示走后端中转（POST /assets），direct 表示浏览器直传 */
  mode: "proxy" | "direct";
  /** 直传意图 ID，登记完成时要带上；mode=direct 时才有 */
  intent_id?: number;
  /** 直传方式：post 是表单直传（POST Policy），put 是预签名 PUT */
  method?: "post" | "put";
  /** 直传地址 */
  url?: string;
  /** post：必须原样放进表单的字段 */
  fields?: Record<string, string>;
  /** put：必须带上的请求头 */
  headers?: Record<string, string>;
  /** 凭证过期时间（ISO 时间串） */
  expires_at?: string;
  /** 直传失败时可由服务器中转并复用同一意图 */
  proxy_supported?: boolean;
};

/** 上传素材的可选项 */
export interface UploadOptions {
  /** 上传进度回调，参数是 0-100 的整数百分比；字节传完后服务端还要处理一会儿，所以到 100 不代表已完成 */
  onProgress?: (percent: number) => void;
  /** 中止信号：触发后上传被取消，uploadAsset 抛出 AbortError / CanceledError（用 isUploadAborted 认） */
  signal?: AbortSignal;
}
