import { useEffect, useState } from "react";

import { getCleanupMedia } from "@/api/storage-cleanup";

export function CleanupMedia({
  id,
  kind,
  title,
  thumbnail = false,
}: {
  id: string;
  kind: string;
  title: string;
  thumbnail?: boolean;
}) {
  const [preview, setPreview] = useState<{ type: "text" | "media"; value: string } | null>();

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void getCleanupMedia(id, controller.signal)
      .then(async (blob) => {
        if (controller.signal.aborted) return;
        if (blob.type.startsWith("text/plain")) {
          if (thumbnail) return;
          const value = await blob.text();
          if (!controller.signal.aborted) setPreview({ type: "text", value });
          return;
        }
        objectUrl = URL.createObjectURL(blob);
        setPreview({ type: "media", value: objectUrl });
      })
      .catch(() => {
        if (!controller.signal.aborted) setPreview(null);
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id, thumbnail]);

  if (!preview) {
    return thumbnail ? null : (
      <p className="text-muted-foreground text-sm">
        {preview === undefined ? "正在读取预览" : "暂无可用预览"}
      </p>
    );
  }
  if (preview.type === "text") {
    return (
      <pre className="bg-muted max-h-64 overflow-auto rounded-md p-3 text-xs break-words whitespace-pre-wrap">
        {preview.value}
      </pre>
    );
  }
  if (kind === "image") {
    return (
      <img
        className={
          thumbnail
            ? "absolute inset-0 size-full object-cover"
            : "max-h-64 rounded-lg object-contain"
        }
        src={preview.value}
        alt={thumbnail ? "" : title}
        onError={() => setPreview(null)}
      />
    );
  }
  if (kind === "video") {
    return (
      <video
        className="max-h-64 w-full rounded-lg"
        controls
        preload="metadata"
        src={preview.value}
        onError={() => setPreview(null)}
      />
    );
  }
  if (kind === "audio") {
    return (
      <audio
        className="w-full"
        controls
        preload="metadata"
        src={preview.value}
        onError={() => setPreview(null)}
      />
    );
  }
  return null;
}
