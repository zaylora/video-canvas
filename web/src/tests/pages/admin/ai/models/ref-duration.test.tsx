import { afterAll, beforeAll, expect, test } from "bun:test";
import type { RefSpec } from "@/api/model/type";
import { installDom, type DomEnv } from "@/tests/helpers/dom";

let dom: DomEnv;
beforeAll(async () => {
  dom = await installDom();
});
afterAll(() => dom?.restore());

test.each([true, false])("切换参考素材开关保留配置中的时长上限（初始 %s）", async (on) => {
  const { RefCardEditor } = await import("@/pages/admin/ai/models/capability-editors");
  const value = { on, max: 3, max_mb: 10, max_total_seconds: 30 };
  let changed: RefSpec | undefined;
  const view = await dom.mount(
    <RefCardEditor
      kind="video"
      value={value}
      onChange={(next) => {
        changed = next;
      }}
    />,
  );
  try {
    const toggle = view.container.querySelector<HTMLButtonElement>('[role="switch"]');
    expect(toggle).not.toBeNull();
    await dom.act(() => toggle!.click());
    expect(changed).toEqual({ ...value, on: !on });
  } finally {
    await view.unmount();
  }
});
