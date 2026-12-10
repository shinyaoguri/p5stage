/**
 * 作品ページの表示モードの決め方 (#321 → #466 / ADR 0079)。URL の指定 → 覚えた値 →
 * 既定 (作品)。正しくない値はどちらも採らない。ADR 0052 の頃の値は読み替える。
 */

import { describe, expect, it } from "vitest";

import {
  DEFAULT_SKETCH_VIEW_MODE,
  resolveSketchViewMode,
} from "../src/lib/sketches/view-mode";

describe("resolveSketchViewMode", () => {
  it("何も無ければ既定は作品だけ", () => {
    expect(DEFAULT_SKETCH_VIEW_MODE).toBe("work");
    expect(resolveSketchViewMode("", null)).toBe("work");
  });

  it("覚えた値を使う", () => {
    expect(resolveSketchViewMode("", "overlay")).toBe("overlay");
    expect(resolveSketchViewMode("?rev=abc", "split")).toBe("split");
  });

  it("URL の ?view= は覚えた値より優先する", () => {
    expect(resolveSketchViewMode("?view=split", "overlay")).toBe("split");
    expect(resolveSketchViewMode("?rev=abc&view=overlay", null)).toBe(
      "overlay"
    );
  });

  it("ADR 0052 の頃の値は読み替える (重ね・操作 → 作品、重ね・読む → 重ね)", () => {
    expect(resolveSketchViewMode("", "interact")).toBe("work");
    expect(resolveSketchViewMode("", "read")).toBe("overlay");
    expect(resolveSketchViewMode("?view=read", "split")).toBe("overlay");
    expect(resolveSketchViewMode("?view=interact", "overlay")).toBe("work");
  });

  it("正しくない値は採らず、次の候補へ回る", () => {
    expect(resolveSketchViewMode("?view=stacked", "split")).toBe("split");
    expect(resolveSketchViewMode("?view=", "nope")).toBe("work");
    expect(resolveSketchViewMode("?view=SPLIT", null)).toBe("work");
    // 読み替えの表の継承したキーを値と取り違えない
    expect(resolveSketchViewMode("?view=toString", "constructor")).toBe("work");
  });
});
