import { Container, Graphics } from "pixi.js";
import type { OverviewCard } from "./overview-scene";

/** 剧本行和音频波形批量绘制，静态标记不订阅视口，也不创建文字纹理。 */
function addContent(graphics: Graphics, card: OverviewCard) {
  const { x, y, width, height } = card;
  const cy = y + height / 2;
  if (card.kind === "audio") {
    const unit = Math.min(width, height) / 15;
    for (const [index, level] of [2, 4, 7, 3, 5, 2, 4].entries()) {
      graphics.rect(
        x + width / 2 + (index - 3.5) * unit * 1.4,
        cy - (level * unit) / 2,
        unit * 0.75,
        level * unit,
      );
    }
    return;
  }
  const gap = Math.min(38, height / 6);
  for (const [index, length] of [0.52, 0.72, 0.64, 0.38].entries()) {
    graphics.rect(x + width * 0.14, cy + (index - 1.65) * gap, width * length, gap * 0.3);
  }
}

/** 只保存两种媒体符号的几何。封面上屏后隐藏该卡片的符号，透明图片也不会透出占位。 */
export function overviewMarks(cards: readonly OverviewCard[], color: (token: string) => number) {
  const marks = new Container();
  const content = new Graphics();
  const badges = new Graphics();
  const placeholders = new Map<string, Graphics>();
  const symbols = new Map<string, Graphics>();
  const ink = { color: color("--muted-foreground"), alpha: 0.52 };
  for (const card of cards) {
    const { x, y, width, height, kind, status } = card;
    const size = Math.min(width, height);
    if (kind === "image" || kind === "video" || kind === "cut" || kind === "director") {
      const key = kind === "image" ? "image" : "video";
      let template = symbols.get(key);
      if (!template) {
        template = new Graphics();
        if (key === "image")
          template.poly([-5, 3, -2, -1, 0, 1, 2, -2, 5, 3]).circle(-2.8, -2.8, 1);
        else template.poly([-3, -4, 4, 0, -3, 4]);
        template.fill(ink);
        symbols.set(key, template);
      }
      const icon = template.clone();
      icon.position.set(x + width / 2, y + height / 2);
      icon.scale.set(Math.min(9, size / 28));
      marks.addChild(icon);
      if (card.preview) placeholders.set(card.id, icon);
    } else {
      addContent(content, card);
    }
    if (status) {
      const r = Math.min(18, size / 10);
      badges
        .circle(x + width - r * 1.7, y + r * 1.7, r)
        .fill(color(status === "error" ? "--destructive" : "--status-running"));
    }
  }
  content.fill(ink);
  marks.addChild(content);
  return { marks, badges, placeholders };
}
