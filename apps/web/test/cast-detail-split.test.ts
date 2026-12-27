/** 面の一覧と調整の境目 (#1448)。 */

import { expect, it } from "vitest";

import { readShare } from "../src/scripts/cast/detail-split";

it("覚えた割合を読み、どちらかが潰れる値は範囲に収め、読めない値は中身に合わせる", () => {
  expect(readShare("0.4")).toBe(0.4);
  expect(readShare("0.01")).toBe(0.2);
  expect(readShare("9")).toBe(0.7);
  expect(readShare("half")).toBeNull();
  expect(readShare(null)).toBeNull();
});
