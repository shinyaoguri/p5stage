import { describe, expect, it } from "vitest";

import {
  SPLIT_RATIO_DEFAULT,
  SPLIT_RATIO_MAX,
  SPLIT_RATIO_MIN,
  clampSplitRatio,
  ratioAfterKey,
  ratioAtPointer,
} from "../src/scripts/editor/split-ratio";

describe("clampSplitRatio (#182)", () => {
  it("範囲の中はそのまま", () => {
    expect(clampSplitRatio(0.5)).toBe(0.5);
    expect(clampSplitRatio(SPLIT_RATIO_MIN)).toBe(SPLIT_RATIO_MIN);
    expect(clampSplitRatio(SPLIT_RATIO_MAX)).toBe(SPLIT_RATIO_MAX);
  });

  it("範囲の外は端に寄せる", () => {
    expect(clampSplitRatio(0)).toBe(SPLIT_RATIO_MIN);
    expect(clampSplitRatio(1)).toBe(SPLIT_RATIO_MAX);
  });

  it("数でないものは既定へ倒す", () => {
    expect(clampSplitRatio(Number.NaN)).toBe(SPLIT_RATIO_DEFAULT);
    expect(clampSplitRatio(Number.POSITIVE_INFINITY)).toBe(SPLIT_RATIO_DEFAULT);
  });
});

describe("ratioAtPointer (#182)", () => {
  it("器の左端からの割合を返す (window の左端ではない)", () => {
    expect(ratioAtPointer(400, { left: 100, width: 1000 })).toBeCloseTo(0.3);
  });

  it("器の外へ出たら端で止まる", () => {
    expect(ratioAtPointer(0, { left: 100, width: 1000 })).toBe(SPLIT_RATIO_MIN);
    expect(ratioAtPointer(5000, { left: 100, width: 1000 })).toBe(
      SPLIT_RATIO_MAX
    );
  });

  it("幅が無い (隠れている) ときは既定", () => {
    expect(ratioAtPointer(10, { left: 0, width: 0 })).toBe(SPLIT_RATIO_DEFAULT);
  });
});

describe("ratioAfterKey (#182)", () => {
  it("左右の矢印で少しずつ動く", () => {
    expect(ratioAfterKey(0.5, "ArrowLeft")).toBeCloseTo(0.48);
    expect(ratioAfterKey(0.5, "ArrowRight")).toBeCloseTo(0.52);
  });

  it("端を越えない", () => {
    expect(ratioAfterKey(SPLIT_RATIO_MIN, "ArrowLeft")).toBe(SPLIT_RATIO_MIN);
    expect(ratioAfterKey(SPLIT_RATIO_MAX, "ArrowRight")).toBe(SPLIT_RATIO_MAX);
  });

  it("Home / End で端まで", () => {
    expect(ratioAfterKey(0.5, "Home")).toBe(SPLIT_RATIO_MIN);
    expect(ratioAfterKey(0.5, "End")).toBe(SPLIT_RATIO_MAX);
  });

  it("ほかのキーは動かさない", () => {
    expect(ratioAfterKey(0.5, "ArrowUp")).toBeNull();
    expect(ratioAfterKey(0.5, "a")).toBeNull();
  });
});
