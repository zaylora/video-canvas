import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { useTranslation } from "react-i18next";

import { reportMediaAspect } from "@/hooks/use-media-aspect";
import { DURATION, EASE_OUT } from "@/lib/motion";
import { cn } from "@/lib/utils";
import {
  isScopedMedia,
  posterRetryDelay,
  posterRetryUrl,
  variantUrl,
  type MediaVariant,
} from "@/utils/canvas/media-lod";
import { isMediaPending, type MediaLoadState } from "@/utils/canvas/media-pending";

import { useLowDetail, useNodeSelected } from "./hooks/use-low-detail";
import { MediaSkeleton } from "./media-skeleton";
import { ImagePlaceholderIcon, VideoPlaceholderIcon } from "./placeholder-icons";
import { OverviewBackdrop, PreviewBridgeContext, useOverviewBackdrop } from "./preview-bridge";
import { observeScopedPreview } from "./scoped-preview";

/** 用显示图本身提供画幅。缓存命中时 ref 也能读到尺寸，不额外创建 Image。 */
function useDisplayImage(
  src: string,
  variant: MediaVariant,
  setState: (state: MediaLoadState) => void,
  original = false,
  onRetry?: (attempt: number) => void,
) {
  /** 只有声明了缩略图能力的协作入口能区分暂未就绪与授权失效。旧地址继续由 img 直接加载。 */
  const scopedUrl =
    !original && isScopedMedia(src) && variantUrl(src, "thumb").hasVariant
      ? variantUrl(src, variant).url
      : undefined;
  const bridge = useContext(PreviewBridgeContext);
  const source = useMemo(
    () => (bridge ? variantUrl(src, variant, "overview").url : ""),
    [bridge, src, variant],
  );
  const release = useRef<(() => void) | undefined>(undefined);
  const loaded = useCallback(
    (image: HTMLImageElement) => {
      reportMediaAspect(
        src,
        variant === "poster" ? "video" : "image",
        image.naturalWidth,
        image.naturalHeight,
        original,
      );
      setState("loaded");
    },
    [src, variant, original, setState],
  );
  const ref = useCallback(
    (image: HTMLImageElement | null) => {
      release.current?.();
      release.current = undefined;
      if (!image) return;
      if (scopedUrl) {
        release.current = observeScopedPreview(
          scopedUrl,
          { image, fail: () => setState("failed"), onRetry },
          bridge?.subscribeScoped,
        );
        return;
      }
      if (bridge) release.current = bridge.attach(source, image);
      if (image.complete && image.naturalWidth > 0) loaded(image);
    },
    [bridge, source, loaded, scopedUrl, setState, onRetry],
  );
  return {
    source,
    scoped: !!scopedUrl,
    props: {
      ref,
      onLoad: (event: React.SyntheticEvent<HTMLImageElement>) => loaded(event.currentTarget),
      onError: () => setState("failed"),
    },
  };
}

type MediaPreviewProps = {
  /** 素材地址（payload 里的稳定地址，不带变体） */
  src: string;
  /** 替代文字 */
  alt?: string;
  /**
   * 加载策略：
   * lod 按画布缩放与节点选中状态在缩略图和原图间切换，只能用在画布节点内；
   * thumb 固定只看缩略图（素材抽屉、历史条等小图位），缩略图失败才退回原图；
   * full 不依赖画布缩放，先出缩略图、原图加载完再叠上去（对话结果格等画布外的大图位）。
   */
  mode?: "lod" | "thumb" | "full";
  /** img 的 object-fit 类，默认 contain */
  fit?: "contain" | "cover";
  className?: string;
  /** 拖拽缩略图时要禁掉浏览器原生的图片拖拽 */
  draggable?: boolean;
  /** 特定节点沿用自身的素材不可用提示。 */
  fallback?: React.ReactNode;
};

/**
 * 图片预览的统一出口：低缩放且未选中时只请求 `?v=thumb`，
 * 放大或选中后在缩略图上叠原图，原图加载完成再淡入，避免闪白。
 * 缩略图失败自动改用原图，受限协作低清图失败不发起额外的原件请求。
 * 两层都还没加载出来时盖一层灰色扫光占位（设计稿 6.12），缩略图到了就淡入替换它。
 * 填满父级盒子，画幅由父级决定（节点预览框固定 16:9）。
 */
export function MediaPreview({ mode = "lod", ...rest }: MediaPreviewProps) {
  return mode === "lod" ? (
    <LodImage {...rest} />
  ) : (
    <ImageLayers {...rest} preferThumb={mode === "thumb"} />
  );
}

/** 订阅缩放与选中的外壳：布尔值翻转才会重渲染 */
function LodImage(props: Omit<MediaPreviewProps, "mode">) {
  const low = useLowDetail();
  const selected = useNodeSelected();
  return <ImageLayers {...props} preferThumb={low && !selected} />;
}

type ImageLayersProps = Omit<MediaPreviewProps, "mode"> & {
  /** 此刻是否只需要缩略图 */
  preferThumb: boolean;
};

/** src 变了就整体重置加载状态 */
function ImageLayers(props: ImageLayersProps) {
  return <ImageLayersInner key={props.src} {...props} />;
}

function ImageLayersInner({
  src,
  alt = "",
  preferThumb,
  fit = "contain",
  className,
  draggable,
  fallback,
}: ImageLayersProps) {
  const { t } = useTranslation("canvas");
  const reduce = useReducedMotion();
  const thumb = variantUrl(src, "thumb");
  const [thumbState, setThumbState] = useState<MediaLoadState>("pending");
  const [originalState, setOriginalState] = useState<MediaLoadState>("pending");
  const preview = useDisplayImage(src, "thumb", setThumbState);
  const original = useDisplayImage(src, "thumb", setOriginalState, true);

  const thumbUsable = thumb.hasVariant && thumbState !== "failed";
  /** 缩小时如果原图比缩略图先到，保留它直到缩略图真正加载完成。 */
  const keepOriginal = originalState === "loaded" && thumbState === "pending";
  const showOriginal =
    !preferThumb || !thumb.hasVariant || keepOriginal || (!thumbUsable && !isScopedMedia(src));
  const showBroken = !thumbUsable && (!showOriginal || originalState === "failed");
  const fitClass = fit === "cover" ? "object-cover" : "object-contain";
  /** 没渲染的缩略图或原图不算正在等待。 */
  const pending = isMediaPending([
    ...(thumbUsable ? [thumbState] : []),
    ...(showOriginal ? [originalState] : []),
  ]);

  const backdrop = useOverviewBackdrop(preview.source, pending);

  if (showBroken) {
    if (fallback) return fallback;
    return (
      <div
        role="img"
        aria-label={alt || t("mediaPreview.imageFailed")}
        className={cn(
          "text-muted-foreground/45 flex size-full items-center justify-center",
          className,
        )}
      >
        <ImagePlaceholderIcon className="size-1/3 max-w-10" />
      </div>
    );
  }

  return (
    <div className={cn("relative size-full", className)}>
      {pending && backdrop && <OverviewBackdrop source={backdrop} className={fitClass} />}
      {thumbUsable && (
        <motion.img
          src={preview.scoped ? undefined : thumb.url}
          alt={alt}
          loading="lazy"
          decoding="async"
          draggable={draggable}
          initial={false}
          animate={{ opacity: thumbState === "loaded" ? 1 : 0 }}
          transition={{
            duration: reduce || backdrop || originalState === "loaded" ? 0 : DURATION.base,
            ease: EASE_OUT,
          }}
          {...preview.props}
          className={cn("absolute inset-0 size-full", fitClass)}
        />
      )}
      {showOriginal && (
        <motion.img
          src={src}
          alt={thumbUsable ? "" : alt}
          loading="lazy"
          decoding="async"
          draggable={draggable}
          initial={false}
          animate={{ opacity: originalState === "loaded" ? 1 : 0 }}
          transition={{ duration: reduce || backdrop ? 0 : DURATION.base, ease: EASE_OUT }}
          {...original.props}
          className={cn("absolute inset-0 size-full", fitClass)}
        />
      )}
      <MediaSkeleton pending={pending && !backdrop} />
    </div>
  );
}

type VideoPosterProps = {
  /** 视频地址（不带变体） */
  src: string;
  className?: string;
  /** 图标大小类，占位用 */
  iconClassName?: string;
  /**
   * 封面“尘埃落定”时回调：封面加载完成，或确定没有封面（无变体 / 请求失败）。
   * 调用方据此让播放按钮、时长角标和封面一起淡入。
   */
  onSettledChange?: (settled: boolean) => void;
};

/**
 * 视频封面 `?v=poster`：不挂载 video，零视频文件请求。
 * 封面到之前盖一层灰色扫光占位（设计稿 6.12），到了淡入替换它。
 * 地址不归后端管、或封面请求失败（404 等）时显示视频占位图标。
 */
export function VideoPoster({ src, ...rest }: VideoPosterProps) {
  return <VideoPosterInner key={src} src={src} {...rest} />;
}

function VideoPosterInner({ src, className, iconClassName, onSettledChange }: VideoPosterProps) {
  const poster = variantUrl(src, "poster");
  const [state, setState] = useState<MediaLoadState>("pending");
  const [attempt, setAttempt] = useState(0);
  const preview = useDisplayImage(src, "poster", setState, false, setAttempt);
  const backdrop = useOverviewBackdrop(preview.source, state !== "loaded");
  const reduce = useReducedMotion();

  // 封面由后端在素材入库后异步生成：刚上传的视频第一次请求会 404。
  // 失败后按退避间隔再试几次，期间一直显示占位；重试用完才算最终没有封面。
  useEffect(() => {
    /** 新受限入口在读取响应时处理补图，旧入口无法区分撤权与未就绪。 */
    if (state !== "failed" || isScopedMedia(src)) return;
    const delay = posterRetryDelay(attempt);
    if (delay === null) return;
    const timer = setTimeout(() => {
      setAttempt((n) => n + 1);
      setState("pending");
    }, delay);
    return () => clearTimeout(timer);
  }, [src, state, attempt]);

  const retrying = attempt > 0;
  const placeholder = (
    <span className="text-muted-foreground/45 grid size-full place-items-center">
      <VideoPlaceholderIcon className={cn("size-1/3 max-w-10", iconClassName)} />
    </span>
  );
  const noPoster = !poster.hasVariant || state === "failed";
  // 重试中的等待也算“尘埃落定”：占位已经在显示，播放按钮和时长角标不必等封面
  const settled = !!backdrop || noPoster || retrying || state === "loaded";
  useEffect(() => {
    onSettledChange?.(settled);
  }, [settled, onSettledChange]);

  if (noPoster && !backdrop) return placeholder;
  return (
    <div className="relative size-full">
      {state !== "loaded" && backdrop && (
        <OverviewBackdrop source={backdrop} className={cn("object-cover", className)} />
      )}
      {!backdrop && retrying && state !== "loaded" && (
        <div className="absolute inset-0">{placeholder}</div>
      )}
      {!noPoster && (
        <motion.img
          src={preview.scoped ? undefined : posterRetryUrl(poster.url, attempt)}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          initial={false}
          animate={{ opacity: state === "loaded" ? 1 : 0 }}
          transition={{ duration: reduce || backdrop ? 0 : DURATION.base, ease: EASE_OUT }}
          {...preview.props}
          className={cn("size-full object-cover", className)}
        />
      )}
      <MediaSkeleton pending={!backdrop && !retrying && isMediaPending([state])} />
    </div>
  );
}
