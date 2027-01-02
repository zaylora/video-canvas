import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";

import type { ForgotForm as ForgotFormType } from "@/pages/login/forgot-form";
import type { DomEnv } from "@/tests/helpers/dom";

/**
 * 找回密码表单：新密码要输两遍且一致才能提交。
 * 用 jsdom 挂载真实表单，只把后端接口换成可记录调用的假实现。
 */

const resets: { email: string; code: string; password: string }[] = [];
// 只替换这两个接口，其余导出（register 等被别的模块引用）沿用真实实现
const realAuth = await import("@/api/auth");
mock.module("@/api/auth", () => ({
  ...realAuth,
  sendForgotPasswordCode: async () => {},
  resetPasswordByEmail: async (body: { email: string; code: string; password: string }) => {
    resets.push(body);
  },
}));

let dom: DomEnv;
let ForgotForm: typeof ForgotFormType;
let done = 0;
let view: Awaited<ReturnType<DomEnv["mount"]>> | undefined;

beforeAll(async () => {
  const { installDom } = await import("@/tests/helpers/dom");
  dom = await installDom();
  ForgotForm = (await import("@/pages/login/forgot-form")).ForgotForm;
});

/** 移除 DOM 不会解除表单的语言订阅。后续用例切换语言前，先卸载 React 根。 */
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

afterAll(() => dom.restore());

beforeEach(() => {
  resets.length = 0;
  done = 0;
  document.body.innerHTML = "";
});

const field = (container: HTMLElement, id: string) =>
  container.querySelector<HTMLInputElement>(`#${id}`);

/** 填满邮箱、验证码和两次密码，返回挂载结果 */
async function fill(password: string, confirm: string) {
  view = await dom.mount(
    <ForgotForm
      onDone={() => {
        done += 1;
      }}
    />,
  );
  await dom.type(field(view.container, "forgot-email"), "a@x.com");
  await dom.type(field(view.container, "forgot-code"), "123456");
  await dom.type(field(view.container, "forgot-password"), password);
  await dom.type(field(view.container, "forgot-confirm"), confirm);
  return view;
}

const submit = (container: HTMLElement) =>
  dom.click(container.querySelector<HTMLButtonElement>('button[type="submit"]'));

describe("找回密码：新密码输两遍", () => {
  test("表单里有「再次输入新密码」，且是密码框", async () => {
    view = await dom.mount(<ForgotForm onDone={() => {}} />);
    const confirm = field(view.container, "forgot-confirm");
    expect(confirm).not.toBeNull();
    expect(confirm?.getAttribute("placeholder")).toBe("再次输入新密码");
    expect(confirm?.getAttribute("type")).toBe("password");
    expect(confirm?.getAttribute("autocomplete")).toBe("new-password");
  });

  test("两次不一致：提示并拦住，不调用重置接口", async () => {
    const { container } = await fill("newpass123", "newpass124");
    await submit(container);
    await dom.flush();
    expect(resets).toHaveLength(0);
    expect(done).toBe(0);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("两次输入的密码不一致");
  });

  test("确认框留空：提示再次输入，不调用接口", async () => {
    const { container } = await fill("newpass123", "");
    await submit(container);
    await dom.flush();
    expect(resets).toHaveLength(0);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("请再次输入密码");
  });

  test("两次一致：照常提交，只发一份新密码", async () => {
    const { container } = await fill("newpass123", "newpass123");
    await submit(container);
    await dom.flush();
    expect(resets).toEqual([{ email: "a@x.com", code: "123456", password: "newpass123" }]);
    expect(done).toBe(1);
  });

  test("不一致被拦下后改对确认框，能直接提交，之前的提示消失", async () => {
    const { container } = await fill("newpass123", "oops");
    await submit(container);
    await dom.flush();
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    await dom.type(field(container, "forgot-confirm"), "newpass123");
    await submit(container);
    await dom.flush();
    expect(resets).toHaveLength(1);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });
});
