import { expect, test } from "bun:test";
import type { InternalAxiosRequestConfig } from "axios";

import { installDom } from "@/tests/helpers/dom";
import request from "@/utils/requests/request";

test("未配置前端 API 时仍通过同源 API 前缀请求后台", () => {
  expect(request.getUri({ url: "/admin/ai/overview" })).toBe("/api/v1/admin/ai/overview");
});

test("接口返回站点 HTML 时抛出请求错误", async () => {
  const dom = await installDom();
  const adapter = async (config: InternalAxiosRequestConfig) => ({
    config,
    data: "<!doctype html><div id='root'></div>",
    headers: { "content-type": "text/html; charset=utf-8" },
    status: 200,
    statusText: "OK",
  });

  try {
    await expect(
      request.get("/admin/ai/overview", { adapter, silent: true }),
    ).rejects.toMatchObject({
      name: "ApiError",
      code: "INVALID_RESPONSE",
    });
  } finally {
    dom.restore();
  }
});
