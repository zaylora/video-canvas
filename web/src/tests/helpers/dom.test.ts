import { expect, test } from "bun:test";

import { installDom, restoreDomAfterPendingEvents } from "@/tests/helpers/dom";

test("还原 jsdom 前处理已排队的 selectionchange", async () => {
  const previousDocument = globalThis.document;
  const dom = await installDom();
  const eventDocuments: boolean[] = [];
  try {
    const document = dom.win.document;
    document.addEventListener("selectionchange", () => {
      eventDocuments.push(globalThis.document === document);
    });
    document.body.textContent = "画布标题";
    const selection = document.getSelection();
    selection?.selectAllChildren(document.body);
    expect(selection?.toString()).toBe("画布标题");
    expect(eventDocuments).toEqual([]);
  } finally {
    await restoreDomAfterPendingEvents(dom);
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(eventDocuments).toEqual([true]);
  expect(globalThis.document === previousDocument).toBe(true);
});
