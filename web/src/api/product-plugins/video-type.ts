/** 视频节点插件可以读取的受控上下文。 */
export type VideoPluginContext = {
  nodeId?: string;
  assetId?: string;
  label?: string;
  mediaType: "video";
  width?: number;
  height?: number;
  duration?: number;
  frameRate?: number;
  hasAudio?: boolean;
  readOnly: boolean;
};

/** 视频节点的元数据。 */
export type VideoMetadata = {
  width: number;
  height: number;
  duration: number;
  frameRate?: number;
  hasAudio: boolean;
};
/** 视频读取能力，实际调用由宿主会话绑定当前节点。 */
export type VideoPluginApi = {
  read(): Promise<Blob>;
  metadata(): Promise<VideoMetadata>;
  frame(input: { time: number }): Promise<Blob>;
  thumbnails(input: { count: number }): Promise<Blob[]>;
  trim(
    input: { start: number; end: number; keepAudio: boolean },
    onProgress?: (ratio: number) => void,
  ): Promise<Blob>;
};

/** 视频或截帧插件提交给宿主的结果意图。 */
export type VideoOperation =
  | {
      type: "create-node";
      mediaType: "video";
      video: Blob;
      label?: string;
      linkFromSource?: boolean;
    }
  | {
      type: "create-node";
      mediaType: "image";
      image: Blob;
      label?: string;
      linkFromSource?: boolean;
    }
  | {
      type: "replace-node";
      mediaType: "video";
      video: Blob;
      label?: string;
    }
  | { type: "update-node"; label: string };

/** 视频插件首阶段允许的宿主权限。 */
export type VideoPluginPermission =
  | "canvas.selection.read"
  | "canvas.video.read"
  | "canvas.video.metadata"
  | "canvas.video.frame"
  | "canvas.video.thumbnails"
  | "canvas.video.trim"
  | "canvas.asset.create"
  | "canvas.node.create"
  | "canvas.node.replace"
  | "canvas.node.update"
  | "canvas.history.commit";

export type VideoPluginResult =
  | VideoOperation
  | { type: "batch"; operations: Extract<VideoOperation, { mediaType: "image" }>[] };
export type VideoEvent = {
  event: string;
  value?: string;
  video: VideoMetadata;
  start: number;
  end: number;
  time: number;
  keepAudio: boolean;
  times: number[];
};
