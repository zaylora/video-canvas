import { useEffect, useRef } from "react";
import { useStoreApi } from "@xyflow/react";
import { Application, Container, Graphics, GraphicsPath, Text, WebGLRenderer } from "pixi.js";
import type { CanvasEdge, FlowNode } from "@/types";
import { isEdgeHighlighted } from "@/utils/canvas/edge-sweep";
import {
  clipOverviewGeometry,
  overviewEdgePath,
  overviewGroupBorder,
  visibleOverviewCards,
  type OverviewEdge,
  type OverviewRect,
  type OverviewScene,
} from "./overview-scene";
import { overviewMarks } from "./overview-marks";
import { createOverviewCovers } from "./overview-covers";
import { overviewDropTargets, splitOverviewScene, type OverviewGesture } from "./overview-gesture";
import type { OverviewGestureStore } from "./use-overview-gesture";

const CONTENT_REFRESH_MS = 100;

/** 给绘制范围留出平移和缩放的余量，只在视口移出范围时重新生成图元。 */
function expandViewport(viewport: OverviewRect): OverviewRect {
  const { x, y, width, height } = viewport;
  return { x: x - width / 2, y: y - height / 2, width: width * 2, height: height * 2 };
}

function containsViewport(bounds: OverviewRect, viewport: OverviewRect) {
  return (
    viewport.x >= bounds.x &&
    viewport.y >= bounds.y &&
    viewport.x + viewport.width <= bounds.x + bounds.width &&
    viewport.y + viewport.height <= bounds.y + bounds.height
  );
}

/** 每个画布复用同一像素的 2D 缓存，避免首帧反复读取显存。 */
function createThemeReader(element: HTMLElement) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  const colors = new Map<string, { color: number; alpha: number }>();
  let styles = getComputedStyle(element);
  function paint(token: string) {
    const cached = colors.get(token);
    if (cached) return cached;
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = styles.getPropertyValue(token).trim();
    context.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
    const value = { color: r * 65536 + g * 256 + b, alpha: a / 255 };
    colors.set(token, value);
    return value;
  }
  return {
    paint,
    length: (token: string) => Number.parseFloat(styles.getPropertyValue(token)),
    refresh: () => {
      styles = getComputedStyle(element);
      colors.clear();
    },
  };
}

type ThemePaint = ReturnType<typeof createThemeReader>["paint"];

function edgePaints(paint: ThemePaint) {
  const beam = paint("--beam");
  return {
    normal: { ...paint("--edge"), width: 1 },
    highlighted: { ...beam, alpha: beam.alpha * 0.6, width: 1 },
    selected: { ...beam, width: 2 },
  };
}

function edgePaint(line: OverviewEdge): keyof ReturnType<typeof edgePaints> {
  if (line.selected) return "selected";
  return isEdgeHighlighted({
    edgeSelected: false,
    sourceSelected: !!line.source.selected,
    targetSelected: !!line.target.selected,
  })
    ? "highlighted"
    : "normal";
}

function strokeOverviewEdges(
  graphics: Graphics,
  entries: readonly { line: OverviewEdge; movingSource?: boolean }[],
  paints: ReturnType<typeof edgePaints>,
  offset?: { x: number; y: number },
) {
  const paths = {
    normal: new GraphicsPath(),
    highlighted: new GraphicsPath(),
    selected: new GraphicsPath(),
  };
  for (const { line, movingSource } of entries) {
    const sourceOffset = movingSource === true ? offset : undefined;
    const targetOffset = movingSource === false ? offset : undefined;
    const path = new GraphicsPath(overviewEdgePath(line, sourceOffset, targetOffset));
    paths[edgePaint(line)].addPath(path);
  }
  for (const key of ["normal", "highlighted", "selected"] as const) {
    const path = paths[key];
    if (path.instructions.length) graphics.beginPath().path(path).stroke(paints[key]);
  }
}

/** 按组框尺寸限制虚线段数量，避免大组框生成过多图元。 */
function dashedGroupPath({ x, y, width, height }: OverviewRect) {
  const path = new GraphicsPath();
  const radius = Math.min(24, width / 2, height / 2);
  const dash = Math.max(8, (width + height) / 512);
  const right = x + width;
  const bottom = y + height;
  const dashes = (length: number, draw: (start: number, end: number) => void) => {
    for (let start = 0; start < length; start += dash * 2)
      draw(start, Math.min(start + dash, length));
  };
  dashes(width - radius * 2, (start, end) => {
    path.moveTo(x + radius + start, y).lineTo(x + radius + end, y);
    path.moveTo(x + radius + start, bottom).lineTo(x + radius + end, bottom);
  });
  dashes(height - radius * 2, (start, end) => {
    path.moveTo(x, y + radius + start).lineTo(x, y + radius + end);
    path.moveTo(right, y + radius + start).lineTo(right, y + radius + end);
  });
  if (radius <= 0) return path;
  const corners = [
    [right - radius, y + radius, -Math.PI / 2],
    [right - radius, bottom - radius, 0],
    [x + radius, bottom - radius, Math.PI / 2],
    [x + radius, y + radius, Math.PI],
  ];
  for (const [cx, cy, angle] of corners) {
    dashes((Math.PI / 2) * radius, (start, end) => {
      const from = angle + start / radius;
      path.moveTo(cx + radius * Math.cos(from), cy + radius * Math.sin(from));
      path.arc(cx, cy, radius, from, angle + end / radius);
    });
  }
  return path;
}

function geometry(scene: OverviewScene, paint: ThemePaint, paints: ReturnType<typeof edgePaints>) {
  const border = paint("--foreground").color;
  const groupLayer = new Graphics();
  const groups = new Map<OverviewScene["groups"][number]["color"], OverviewScene["groups"]>();
  for (const group of scene.groups) {
    const bucket = groups.get(group.color);
    if (bucket) bucket.push(group);
    else groups.set(group.color, [group]);
  }
  for (const [hue, rectangles] of groups) {
    const color = hue ? paint(`--group-${hue}`).color : border;
    groupLayer.beginPath();
    for (const rect of rectangles)
      groupLayer.roundRect(rect.x, rect.y, rect.width, rect.height, 24);
    groupLayer.fill({ color, alpha: hue ? 0.16 : 0.08 });
  }
  for (const group of scene.groups) {
    const { token, opacity, width } = overviewGroupBorder(group);
    const borderPaint = paint(token);
    groupLayer
      .beginPath()
      .path(dashedGroupPath(group))
      .stroke({
        color: borderPaint.color,
        alpha: borderPaint.alpha * opacity,
        width,
      });
  }

  const edgeLayer = new Graphics();
  strokeOverviewEdges(
    edgeLayer,
    scene.lines.map((line) => ({ line })),
    paints,
  );

  const cards = new Graphics();
  const selection = new Graphics();
  for (const rect of scene.cards) cards.roundRect(rect.x, rect.y, rect.width, rect.height, 18);
  for (const rect of scene.cards) {
    if (rect.selected) selection.roundRect(rect.x, rect.y, rect.width, rect.height, 18);
  }
  cards.fill(paint("--card").color).stroke({ color: border, alpha: 0.08, width: 1 });
  selection.stroke({ ...paint("--node-ring"), width: 2 });

  const { marks, badges, placeholders } = overviewMarks(scene.cards, (token) => paint(token).color);
  const covers = new Container();
  const sceneLayer = new Container();
  const labels = new Container();
  sceneLayer.addChild(groupLayer, edgeLayer, cards, marks, covers, badges, selection, labels);
  return { sceneLayer, covers, labels, placeholders };
}

/** 一个场景更新器负责图元和封面资源，GPU 上下文在图谱变化时可以复用。 */
function createScenePainter(app: Application, host: HTMLElement, scheduleDraw: () => void) {
  let current: Container | undefined;
  let sceneDrawn: OverviewScene | undefined;
  let paintWindow: OverviewRect | undefined;
  let movingIds: ReadonlySet<string> | undefined;
  let lastGesture: OverviewGesture | null = null;
  let movingLayer: Container | undefined;
  let crossing: ReturnType<typeof splitOverviewScene>["crossing"] = [];
  let crossingGraphics: Graphics | undefined;
  let marquee: Graphics | undefined;
  let dropHighlight: Graphics | undefined;
  let dropOutlineWidth = 0;
  let dropGlowWidth = 0;
  let dropGlow: ReturnType<ThemePaint>;
  let paints: ReturnType<typeof edgePaints>;
  let ring = 0;
  const covers = createOverviewCovers(scheduleDraw);
  let still: ReturnType<typeof geometry>;
  let moving: ReturnType<typeof geometry> | undefined;
  let stillScene: OverviewScene;
  let movingScene: OverviewScene | undefined;
  let viewportSignature = "";
  let lastContentRefresh = -Infinity;
  let refreshTimer: number | undefined;
  let firstVisibleDraw = true;
  let contentTimer: number | undefined;
  const { paint, length, refresh } = createThemeReader(host);
  const fontFamily = getComputedStyle(host).fontFamily;

  function showLabels(
    scene: OverviewScene,
    container: Container,
    viewport: OverviewRect,
    zoom: number,
  ) {
    const items = visibleOverviewCards(scene.groups, viewport)
      .filter((item) => item.label && item.width * zoom >= 60)
      .slice(0, 160);
    const visible = new Set(items.map((item) => item.id));
    const existing = new Set<string>();
    for (const child of [...container.children]) {
      if (!visible.has(child.label)) child.destroy();
      else existing.add(child.label);
    }
    for (const item of items) {
      if (existing.has(item.id)) continue;
      const hue = item.labelColor;
      const title = new Text({
        text: item.label,
        style: {
          fill: paint(hue ? `--group-${hue}` : "--muted-foreground").color,
          fontFamily,
          fontWeight: "600",
          fontSize: 56,
        },
        resolution: 0.5,
      });
      title.label = item.id;
      title.position.set(item.x, item.y - 68);
      title.scale.set(Math.min(1, item.width / Math.max(title.width, 1)));
      container.addChild(title);
    }
  }

  function rebuild(
    scene: OverviewScene,
    gesture: Extract<OverviewGesture, { type: "move" }> | undefined,
    bounds: OverviewRect,
  ) {
    sceneDrawn = scene;
    movingIds = gesture?.ids;
    viewportSignature = "";
    lastContentRefresh = -Infinity;
    paints = edgePaints(paint);
    ring = paint("--node-ring").color;
    dropOutlineWidth = length("--canvas-group-drop-outline");
    dropGlowWidth = length("--canvas-group-drop-glow");
    dropGlow = paint("--canvas-group-drop-glow-color");
    current?.destroy({ children: true });
    const split = gesture && splitOverviewScene(scene, gesture.ids, gesture.anchors);
    stillScene = clipOverviewGeometry(split?.still ?? scene, bounds);
    movingScene = split?.moving;
    still = geometry(stillScene, paint, paints);
    moving = movingScene && geometry(movingScene, paint, paints);
    covers.reset(
      stillScene.cards,
      still.covers,
      movingScene?.cards ?? [],
      moving?.covers,
      still.placeholders,
      moving?.placeholders,
    );
    crossing = split?.crossing ?? [];
    crossingGraphics = new Graphics();
    marquee = new Graphics();
    dropHighlight = new Graphics();
    movingLayer = moving?.sceneLayer;
    current = new Container();
    current.addChild(still.sceneLayer, crossingGraphics);
    if (movingLayer) current.addChild(movingLayer);
    current.addChild(dropHighlight, marquee);
    app.stage.addChild(current);
  }

  function refreshContent(
    width: number,
    height: number,
    [x, y, zoom]: readonly [number, number, number],
  ) {
    const signature = `${x},${y},${zoom},${width},${height}`;
    if (signature === viewportSignature) return;
    const now = performance.now();
    const wait = CONTENT_REFRESH_MS - (now - lastContentRefresh);
    if (wait > 0) {
      if (refreshTimer === undefined) {
        refreshTimer = window.setTimeout(() => {
          refreshTimer = undefined;
          scheduleDraw();
        }, wait);
      }
      return;
    }
    viewportSignature = signature;
    lastContentRefresh = now;
    const viewport = { x: -x / zoom, y: -y / zoom, width: width / zoom, height: height / zoom };
    /** 提前加载视口边缘外一小段，轻微平移时封面能连续显示。 */
    const padded = {
      x: viewport.x - viewport.width * 0.1,
      y: viewport.y - viewport.height * 0.1,
      width: viewport.width * 1.2,
      height: viewport.height * 1.2,
    };
    covers.show(padded, movingIds);
    showLabels(stillScene, still.labels, viewport, zoom);
    if (movingScene && moving) showLabels(movingScene, moving.labels, viewport, zoom);
  }

  function draw(
    scene: OverviewScene,
    gesture: OverviewGesture | null,
    width: number,
    height: number,
    transform: readonly [number, number, number],
    visible: boolean,
  ) {
    const ids = gesture?.type === "move" ? gesture.ids : undefined;
    const [x, y, zoom] = transform;
    const viewport = { x: -x / zoom, y: -y / zoom, width: width / zoom, height: height / zoom };
    const bounds =
      paintWindow && containsViewport(paintWindow, viewport)
        ? paintWindow
        : expandViewport(viewport);
    const rebuildScene = sceneDrawn !== scene || movingIds !== ids || bounds !== paintWindow;
    paintWindow = bounds;
    if (rebuildScene) rebuild(scene, gesture?.type === "move" ? gesture : undefined, bounds);
    if (visible) {
      /** 首帧先画结构，封面和文字纹理交给下一帧。 */
      if (firstVisibleDraw) {
        firstVisibleDraw = false;
        contentTimer = window.setTimeout(scheduleDraw, 0);
      } else {
        refreshContent(width, height, transform);
      }
    }
    if (!rebuildScene && gesture === lastGesture) return;
    lastGesture = gesture;
    dropHighlight?.clear();
    if (gesture?.type === "move") {
      const { x, y } = gesture.delta;
      movingLayer?.position.set(x, y);
      if (movingScene && stillScene.groups.length && dropHighlight) {
        for (const box of overviewDropTargets(
          movingScene.cards,
          stillScene.groups,
          gesture.ids,
          gesture.delta,
        )) {
          dropHighlight
            .roundRect(box.x, box.y, box.width, box.height, 24)
            .stroke({ ...dropGlow, width: dropGlowWidth, alignment: 0 })
            .roundRect(box.x, box.y, box.width, box.height, 24)
            .stroke({ color: ring, width: dropOutlineWidth, alignment: 0 });
        }
      }
      if (crossingGraphics && crossing.length) {
        crossingGraphics.clear();
        strokeOverviewEdges(crossingGraphics, crossing, paints, gesture.delta);
      }
    }
    marquee?.clear();
    if (gesture?.type === "marquee") {
      const { x, y, width, height } = gesture.rect;
      marquee?.rect(x, y, width, height).fill({ color: ring, alpha: 0.15 }).stroke({
        color: ring,
        alpha: 0.8,
        width: 2,
        pixelLine: true,
      });
    }
  }

  return {
    draw,
    refreshTheme: () => {
      refresh();
      sceneDrawn = undefined;
      scheduleDraw();
    },
    destroy: () => {
      window.clearTimeout(refreshTimer);
      window.clearTimeout(contentTimer);
      current?.destroy({ children: true });
      covers.destroy();
    },
  };
}

const noop = () => {};

/** 在 1×1 的画布上预编译图元着色器，避免在切换前额外绘制一遍整图。 */
function warmGraphics(app: Application) {
  const sample = new Graphics().rect(0, 0, 1, 1).fill(0xffffff).stroke({ width: 1 });
  app.stage.addChild(sample);
  try {
    app.render();
  } finally {
    sample.destroy();
  }
}

/** 只在视口、尺寸或图谱变化时绘制。上下文丢失时把显示权还给编辑器。 */
export default function GpuLayer({
  scene,
  onReady,
  onError,
  active = true,
  draw = active,
  requested = active,
  gestures,
}: {
  scene: OverviewScene;
  onReady: () => void;
  onError: (message: string) => void;
  active?: boolean;
  /** 预热时允许绘制隐藏的 WebGL 图层。 */
  draw?: boolean;
  /** 达到远景阈值，等当前视口的第一帧画好再交接。 */
  requested?: boolean;
  gestures?: OverviewGestureStore;
}) {
  const host = useRef<HTMLDivElement>(null);
  const sceneRef = useRef(scene);
  const requestDraw = useRef(noop);
  const activeRef = useRef(active);
  const drawRef = useRef(draw);
  const requestedRef = useRef(requested);
  const store = useStoreApi<FlowNode, CanvasEdge>();
  useEffect(() => {
    sceneRef.current = scene;
    requestDraw.current();
  }, [scene]);
  useEffect(() => {
    activeRef.current = active;
    drawRef.current = draw;
    requestedRef.current = requested;
    if (draw) requestDraw.current();
  }, [active, draw, requested]);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const app = new Application();
    let stopped = false;
    let ready = false;
    let warmed = false;
    let frame = 0;
    let painter: ReturnType<typeof createScenePainter> | undefined;
    let unsubscribe: (() => void) | undefined;
    let unsubscribeGestures: (() => void) | undefined;
    let themeObserver: MutationObserver | undefined;
    const contextLost = (event: Event) => {
      event.preventDefault();
      if (!stopped) onError("GPU 上下文丢失");
    };
    function destroy() {
      unsubscribe?.();
      unsubscribeGestures?.();
      themeObserver?.disconnect();
      cancelAnimationFrame(frame);
      requestDraw.current = noop;
      if (!app.renderer) return;
      app.canvas.removeEventListener("webglcontextlost", contextLost);
      painter?.destroy();
      app.destroy({ removeView: true }, { children: true });
    }
    let initialized = false;
    void (async () => {
      try {
        await app.init({
          preference: ["webgl"],
          preferWebGLVersion: 2,
          backgroundAlpha: 0,
          antialias: true,
          resolution: Math.min(window.devicePixelRatio || 1, 2),
          autoDensity: true,
          autoStart: false,
          width: 1,
          height: 1,
        });
        initialized = true;
        if (stopped) {
          app.destroy({ removeView: true }, { children: true });
          return;
        }
        if (!(app.renderer instanceof WebGLRenderer) || app.renderer.context.webGLVersion !== 2)
          throw new Error("当前环境未提供 WebGL2");
        element.appendChild(app.canvas);
        app.canvas.addEventListener("webglcontextlost", contextLost);
        let lastWidth = 0;
        let lastHeight = 0;
        const paintFrame = () => {
          frame = 0;
          if (!drawRef.current) return;
          try {
            if (!requestedRef.current) {
              warmGraphics(app);
              warmed = true;
              return;
            }
            const { width, height, transform } = store.getState();
            if (width <= 0 || height <= 0) return;
            if (width !== lastWidth || height !== lastHeight) {
              app.renderer.resize(width, height);
              lastWidth = width;
              lastHeight = height;
            }
            app.stage.position.set(transform[0], transform[1]);
            app.stage.scale.set(transform[2]);
            painter?.draw(
              sceneRef.current,
              gestures?.getState() ?? null,
              width,
              height,
              transform,
              activeRef.current,
            );
            app.render();
            warmed = true;
            if (!ready) {
              ready = true;
              onReady();
            }
          } catch (error) {
            if (!stopped) onError(error instanceof Error ? error.message : "GPU 绘制失败");
          }
        };
        const scheduleDraw = () => {
          if (!frame && drawRef.current && (requestedRef.current || !warmed))
            frame = requestAnimationFrame(paintFrame);
        };
        requestDraw.current = scheduleDraw;
        painter = createScenePainter(app, element, scheduleDraw);
        themeObserver = new MutationObserver(() => painter?.refreshTheme());
        themeObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ["class"],
        });
        unsubscribeGestures = gestures?.subscribe(scheduleDraw);
        scheduleDraw();
        unsubscribe = store.subscribe((next, previous) => {
          if (
            next.transform !== previous.transform ||
            next.width !== previous.width ||
            next.height !== previous.height
          )
            scheduleDraw();
        });
      } catch (error) {
        if (!stopped) onError(error instanceof Error ? error.message : "GPU 初始化失败");
      }
    })();
    return () => {
      stopped = true;
      if (initialized) destroy();
    };
  }, [gestures, onError, onReady, store]);

  return (
    <div
      ref={host}
      aria-hidden="true"
      hidden={!active}
      className="pointer-events-none absolute inset-0 z-0"
    />
  );
}
