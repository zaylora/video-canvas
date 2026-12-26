import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { GenerationOp } from "@/api/model/type";
import { ComposerRefs } from "@/components/home/composer-refs";
import { defaultCapabilities } from "@/utils/admin/model-template";

test("创作输入框按当前生成方式显示图片上限，切换方式后正确标识多余参考图", () => {
  const caps = defaultCapabilities("video");
  caps.refs.image = { on: true, max: 30, max_i2v: 2, max_mb: 10 };
  const render = (op: GenerationOp) =>
    renderToStaticMarkup(
      <ComposerRefs
        modelReady
        caps={caps}
        op={op}
        refs={["1", "2", "3"].map((id) => ({
          id,
          name: id,
          assetId: id,
          kind: "image",
          status: "done",
        }))}
        onFiles={() => {}}
        onRetry={() => {}}
        onRemove={() => {}}
      />,
    );
  const i2v = render("i2v");
  expect(i2v).toContain("图片最多 2 个");
  expect(i2v).toContain("超出当前模型的图片参考数量（最多 2 个）");
  const omni = render("omni");
  expect(omni).toContain("图片最多 30 个");
  expect(omni).not.toContain("超出当前模型");
});
