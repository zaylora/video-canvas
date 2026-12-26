import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import { ArrowUpRight, Copy, ImageIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useComposerStore } from "@/store/composer";
import { copyToClipboard } from "@/utils/admin/clipboard";

export const examples = ["casting", "bottle", "station", "dunes"] as const;
export type Example = (typeof examples)[number];
/** 图集按三行三列排列。人物定妆有独立大图。 */
const cells = { bottle: 2, station: 0, dunes: 8 };

export function Cover({ id }: { id: Example }) {
  const { t } = useTranslation("home");
  const alt = t(`gallery.${id}.alt`);
  const [failed, setFailed] = useState(false);
  const cell = id === "casting" ? null : cells[id];
  return (
    <div className="bg-muted text-muted-foreground relative grid aspect-video w-full place-items-center overflow-hidden rounded-2xl">
      {failed ? (
        <span role="img" aria-label={alt}>
          <ImageIcon aria-hidden />
        </span>
      ) : (
        <img
          src={cell === null ? "/skills/hero.webp" : "/skills/atlas1.webp"}
          alt={alt}
          onError={() => setFailed(true)}
          className="absolute size-full max-w-none object-cover"
          style={
            cell === null
              ? undefined
              : {
                  width: "300%",
                  height: "300%",
                  left: -(cell % 3) * 100 + "%",
                  top: -Math.floor(cell / 3) * 100 + "%",
                }
          }
        />
      )}
    </div>
  );
}

/** 仅填文字，不改模型参数。发送中或已有草稿时仍可单独复制。 */
export function ExampleActions({ id }: { id: Example }) {
  const { t } = useTranslation("home");
  const navigate = useNavigate();
  const text = t(`gallery.${id}.text`);
  const [result, setResult] = useState<"copied" | "failed">();
  const occupied = useComposerStore((s) => s.sending || !!s.text || s.refs.length > 0);
  function useExample() {
    const state = useComposerStore.getState();
    if (state.sending || state.text || state.refs.length) return;
    state.setMode("image");
    state.fill(text);
    navigate("/");
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {!occupied && (
        <Button className="rounded-full" data-use onClick={useExample}>
          {t("gallery.use")}
          <ArrowUpRight aria-hidden />
        </Button>
      )}
      <Button
        variant="outline"
        className="rounded-full"
        onClick={async () => setResult((await copyToClipboard(text)) ? "copied" : "failed")}
      >
        <Copy aria-hidden />
        {t("gallery.copy")}
      </Button>
      {result && (
        <span role="status" className="text-muted-foreground text-sm">
          {t(`gallery.${result}`)}
        </span>
      )}
      {occupied && <p className="text-muted-foreground w-full text-sm">{t("gallery.draft")}</p>}
    </div>
  );
}
