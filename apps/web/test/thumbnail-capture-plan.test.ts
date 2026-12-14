/**
 * 撮影モードの判断 (#891 / ADR 0134・0135)。入れない理由の順と、録画の経過の表示。
 */

import { describe, expect, it } from "vitest";

import {
  captureBlockedReason,
  overlaps,
  recordingProgress,
  type CaptureReadiness,
} from "../src/scripts/sketch/thumbnail-capture-plan";

const READY: CaptureReadiness = {
  saved: true,
  frozen: false,
  unsaved: false,
  showingSaved: true,
  uncapturable: false,
};

describe("captureBlockedReason", () => {
  it("保存した版の実行が出ていれば入れる", () => {
    expect(captureBlockedReason(READY)).toBeNull();
  });

  it("保存前・凍結中は入れない", () => {
    expect(captureBlockedReason({ ...READY, saved: false })).toContain(
      "保存した作品"
    );
    expect(captureBlockedReason({ ...READY, frozen: true })).toContain(
      "Gist が削除"
    );
  });

  it("保存していない変更があれば入れない (サムネイルは保存した版に付く)", () => {
    expect(captureBlockedReason({ ...READY, unsaved: true })).toContain(
      "保存していない変更"
    );
  });

  it("最後の実行が保存した版と違えば入れない (#334)", () => {
    expect(captureBlockedReason({ ...READY, showingSaved: false })).toContain(
      "実行すると"
    );
  });

  it("撮れなかった実行のままなら入れない", () => {
    expect(captureBlockedReason({ ...READY, uncapturable: true })).toContain(
      "撮れません"
    );
  });

  it("保存していない変更は、実行の食い違いより先に言う (保存すれば実行も揃う)", () => {
    expect(
      captureBlockedReason({ ...READY, unsaved: true, showingSaved: false })
    ).toContain("保存していない変更");
  });
});

describe("recordingProgress", () => {
  it("経過を 0〜長さに収めて、秒の小数 1 桁で出す", () => {
    expect(recordingProgress(1200, 2000)).toEqual({
      ratio: 0.6,
      label: "1.2 / 2.0 秒",
    });
    expect(recordingProgress(-5, 2000).ratio).toBe(0);
    expect(recordingProgress(9000, 2000)).toEqual({
      ratio: 1,
      label: "2.0 / 2.0 秒",
    });
  });
});

describe("overlaps", () => {
  const stage = { left: 0, top: 0, right: 800, bottom: 600 };

  it("重なれば true、辺が接するだけなら false", () => {
    expect(
      overlaps({ left: 600, top: 40, right: 900, bottom: 400 }, stage)
    ).toBe(true);
    expect(
      overlaps({ left: 800, top: 40, right: 1000, bottom: 400 }, stage)
    ).toBe(false);
  });
});
