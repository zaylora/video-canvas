import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PluginDialogBody, fitPluginPreview } from "@/product-plugins/dialog";

test("弹窗适配竖图、横图和窄屏的预览空间", () => {
  expect(fitPluginPreview({ width: 600, height: 400 }, { w: 300, h: 600 })).toEqual({
    width: 200,
    height: 400,
  });
  expect(fitPluginPreview({ width: 300, height: 500 }, { w: 1200, h: 600 })).toEqual({
    width: 300,
    height: 150,
  });
});

test("弹窗操作与确认在独立区域，原图预览保留", () => {
  const html = renderToStaticMarkup(
    <PluginDialogBody
      title="裁切"
      controls={<button>正方形</button>}
      footer={<button>生成图片</button>}
      preview={<img alt="原图" src="/image.png" />}
    />,
  );
  expect(html).toContain("正方形");
  expect(html).toContain("生成图片");
  expect(html).toContain("/image.png");
  expect(html.indexOf("正方形")).toBeLessThan(html.indexOf("生成图片"));
});
