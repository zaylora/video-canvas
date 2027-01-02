import { useState } from "react";
import { ImageOff } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";

type NodeImageProps = {
  src: string;
  alt: string;
  className?: string;
  compact?: boolean;
};

export function NodeImage(props: NodeImageProps) {
  return <NodeImageContent key={props.src} {...props} />;
}

/** 角色图、补充图和导演台封面共用同一素材不可用提示。 */
export function NodeImageUnavailable({
  className,
  compact,
}: Pick<NodeImageProps, "className" | "compact">) {
  const { t } = useTranslation("canvas");
  return (
    <span
      role="img"
      aria-label={t("nodeImage.unavailable")}
      title={t("nodeImage.unavailable")}
      className={cn(
        "text-muted-foreground flex items-center gap-1 p-1.5 text-xs",
        compact && "justify-center",
        className,
      )}
    >
      <ImageOff className="size-4 shrink-0" />
      {!compact && t("nodeImage.unavailable")}
    </span>
  );
}

function NodeImageContent({ src, alt, className, compact }: NodeImageProps) {
  const [failed, setFailed] = useState(false);
  if (failed) return <NodeImageUnavailable className={className} compact={compact} />;
  return (
    <img
      src={src}
      alt={alt}
      draggable={false}
      className={className}
      onError={() => setFailed(true)}
    />
  );
}
