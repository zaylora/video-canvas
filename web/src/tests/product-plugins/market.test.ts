import { test, expect } from "bun:test";
import { marketAction, matchesListing } from "@/product-plugins/market";
test("free releases can install without a marketplace account, paid ones stay locked", () => {
  expect(marketAction(0, "1", "")).toBe("prepare");
  expect(marketAction(199, "1", "")).toBe("paid");
  expect(marketAction(0, "1", "1")).toBe("active");
  expect(
    matchesListing(
      { title: "Cover", author: "Studio", id: "example.cover", node: "video" },
      "studio",
      "video",
    ),
  ).toBe(true);
  expect(
    matchesListing(
      { title: "Cover", author: "Studio", id: "example.cover", node: "video" },
      "",
      "image",
    ),
  ).toBe(false);
});
