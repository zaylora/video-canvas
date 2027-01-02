import type { CanvasVersion } from "@/utils/canvas/collaboration-version";

import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import { createPreviewBridge, PreviewBridgeContext } from "@/components/canvas/preview-bridge";
import type { CanvasTool } from "@/components/canvas";
import type { SaveStatus } from "@/utils/canvas/save-status";
import type { CanvasHistory } from "@/hooks/use-canvas-history";
import type { FillUploadActions } from "@/hooks/use-fill-upload";
import type { FlowNode, NodeKind } from "@/types";
import type { SettingModelGroup } from "@/components/setting";
import type { CanvasGraphAdapter } from "./graph-adapter";
import type { CanvasSession } from "@/components/canvas-workbench/canvas-session";

/**
 * 编辑器对外的命令。引用稳定，读的永远是画布当前的数据，不另存一份。
 * 既可以经 CanvasEditor 的 commandsRef 在编辑器外使用，也包含在 useCanvasEditor() 的返回值里。
 */
export type CanvasEditorCommands = {
  /** 读取当前的全部节点（含组、含选中状态），列表视图读这份，不另存 */
  getNodes: () => FlowNode[];
  /** 选中并把视口飞到该节点；节点不存在返回 false */
  focusNode: (id: string) => boolean;
  /** 只选中该节点（其余取消选中），不动视口；节点不存在返回 false */
  selectNode: (id: string) => boolean;
  /** 只把视口飞到该节点，不改选中；节点不存在返回 false */
  locateNode: (id: string) => boolean;
  /** 取消所有节点的选中（列表视图盖在画布上时，免得 Delete 键误删画布里选着的节点） */
  clearSelection: () => void;
};

/**
 * 编辑器的状态和动作，给 overlay / aside 插槽里的外壳组件用（顶栏、底栏、列表视图……）。
 * 节点数据通过 useCanvasEditorNodes 单独订阅，事件处理也可以用 getNodes() 读取。
 */
export type CanvasEditorApi = CanvasEditorCommands & {
  canvasId: string;
  graphAdapter: CanvasGraphAdapter;
  /** 当前工作台会话，由 CanvasEditor 的会话宿主注册；嵌入式编辑器可以为空。 */
  session?: CanvasSession | null;
  title: string;
  /**
   * 只能看、不能改。另一标签页正拿着编辑锁时是这个状态：
   * 顶栏改名、底栏新建、上传、撤销重做这些入口据此收起来。
   */
  readOnly: boolean;
  /** 改名并保存；失败会自己回滚并提示 */
  rename: (next: string) => Promise<boolean>;
  saveStatus: SaveStatus;
  getVersion: () => CanvasVersion;
  /** 立刻保存；返回是否保存成功 */
  saveNow: () => Promise<boolean>;
  tool: CanvasTool;
  setTool: (tool: CanvasTool) => void;
  history: CanvasHistory;
  minimap: boolean;
  setMinimap: (open: boolean) => void;
  /** 在视口中心新建一个指定种类的节点（页面的底栏、空状态用） */
  addAtCenter: (kind: NodeKind) => void;
  /** 选文件上传，节点落在视口中心 */
  uploadAtCenter: () => void;
  /** 打开资产库弹框，引入的素材落在视口中心 */
  openAssetPicker: () => void;
  modelGroups: readonly SettingModelGroup[];
  /** 往空节点里放素材（上传 / 素材库）、按文件新建并放好的节点 */
  fill: FillUploadActions;
};

const CanvasEditorApiContext = createContext<CanvasEditorApi | null>(null);

export const CanvasEditorApiProvider = CanvasEditorApiContext.Provider;

/** 取编辑器的状态和命令；只能在 CanvasEditor 的 overlay / aside 插槽（或其内部）里用 */
export function useCanvasEditor(): CanvasEditorApi {
  const api = useContext(CanvasEditorApiContext);
  if (!api) throw new Error("useCanvasEditor 必须在 CanvasEditor 内部使用");
  return api;
}

const CanvasEditorNodesContext = createContext<StoreApi<FlowNode[]> | null>(null);

/** 切换画布时随 key 一起更换图像索引，旧画布的像素不会出现在新画布中。 */
function CanvasPreviews({ children }: { children: ReactNode }) {
  const [bridge] = useState(createPreviewBridge);
  return <PreviewBridgeContext value={bridge}>{children}</PreviewBridgeContext>;
}

/** 发布编辑器已提交的节点快照，订阅者可以只取需要的派生值。 */
export function CanvasEditorProviders({
  api,
  nodes,
  children,
}: {
  api: CanvasEditorApi;
  nodes: FlowNode[];
  children: ReactNode;
}) {
  const [store] = useState(() => createStore<FlowNode[]>(() => nodes));
  useLayoutEffect(() => {
    store.setState(nodes, true);
  }, [nodes, store]);
  return (
    <CanvasEditorApiProvider value={api}>
      <CanvasEditorNodesContext.Provider value={store}>
        <CanvasPreviews key={api.canvasId}>{children}</CanvasPreviews>
      </CanvasEditorNodesContext.Provider>
    </CanvasEditorApiProvider>
  );
}

const allNodes = (nodes: FlowNode[]) => nodes;

/** 订阅编辑器节点（含组），可用选择器只订阅所需字段。 */
export function useCanvasEditorNodes(): FlowNode[];
export function useCanvasEditorNodes<T>(selector: (nodes: FlowNode[]) => T): T;
export function useCanvasEditorNodes<T>(selector?: (nodes: FlowNode[]) => T): T | FlowNode[] {
  const store = useContext(CanvasEditorNodesContext);
  if (!store) throw new Error("useCanvasEditorNodes 必须在 CanvasEditor 内部使用");
  return useStore<StoreApi<FlowNode[]>, T | FlowNode[]>(store, selector ?? allNodes);
}
