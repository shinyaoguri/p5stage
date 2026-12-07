/**
 * 作品ページの表示モードの決め方 (#321)。URL の指定 → 覚えた値 → 既定 (重ね・操作)。
 * 正しくない値はどちらも採らない。
 */

import { describe, expect, it } from "vitest";

import {
  DEFAULT_SKETCH_VIEW_MODE,
  resolveSketchViewMode,
} from "../src/lib/sketches/view-mode";

describe("resolveSketchViewMode", () => {
  it("何も無ければ既定は重ね・操作", () => {
    expect(DEFAULT_SKETCH_VIEW_MODE).toBe("interact");
    expect(resolveSketchViewMode("", null)).toBe("interact");
  });

  it("覚えた値を使う", () => {
    expect(resolveSketchViewMode("", "read")).toBe("read");
    expect(resolveSketchViewMode("?rev=abc", "split")).toBe("split");
  });

  it("URL の ?view= は覚えた値より優先する", () => {
    expect(resolveSketchViewMode("?view=split", "read")).toBe("split");
    expect(resolveSketchViewMode("?rev=abc&view=read", null)).toBe("read");
  });

  it("正しくない値は採らず、次の候補へ回る", () => {
    expect(resolveSketchViewMode("?view=stacked", "split")).toBe("split");
    expect(resolveSketchViewMode("?view=", "nope")).toBe("interact");
    expect(resolveSketchViewMode("?view=SPLIT", null)).toBe("interact");
  });
});
