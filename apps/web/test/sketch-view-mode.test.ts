/**
 * 表示モードの決め方 (#321 → #466 / ADR 0079 → #633 / ADR 0099 決定 4)。URL の指定 →
 * 覚えた値 → 既定 (作品)。正しくない値はどちらも採らない。ADR 0052 の頃の値は読み替える。
 * 見え方は「コード」(出す / 隠す) と「分ける」の 2 値で、作品ページの値とエディタの
 * 古い 3 択はそこへ読み替える。
 */

import { describe, expect, it } from "vitest";

import {
  DEFAULT_SKETCH_VIEW_MODE,
  editorCodeView,
  effectiveLayout,
  resolveSketchCodeView,
  resolveSketchViewMode,
  sketchViewModeOf,
  toggleCode,
  toggleSplit,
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

describe("resolveSketchCodeView", () => {
  it("既定はコードを隠し、並べ方は重ね", () => {
    expect(resolveSketchCodeView("", null, null)).toEqual({
      code: false,
      split: false,
    });
  });

  it("作品ページの値 (?view= と覚えた値) を 2 値に読み替える", () => {
    expect(resolveSketchCodeView("?view=work", null, null)).toEqual({
      code: false,
      split: false,
    });
    expect(resolveSketchCodeView("?view=overlay", null, "split")).toEqual({
      code: true,
      split: false,
    });
    expect(resolveSketchCodeView("", "split", null)).toEqual({
      code: true,
      split: true,
    });
    // ADR 0052 の頃の値も通る。
    expect(resolveSketchCodeView("?view=interact", null, null)).toEqual({
      code: false,
      split: false,
    });
  });

  it("コードを隠した値は並べ方を持たないので、別に覚えた並べ方を使う", () => {
    expect(resolveSketchCodeView("", "work", "split")).toEqual({
      code: false,
      split: true,
    });
    expect(resolveSketchCodeView("?view=work", "split", "split")).toEqual({
      code: false,
      split: true,
    });
    // 覚えた並べ方が正しくなければ重ね。
    expect(resolveSketchCodeView("", "work", "stacked")).toEqual({
      code: false,
      split: false,
    });
  });
});

describe("sketchViewModeOf", () => {
  it("隠していれば並べ方を問わず作品。出していれば並べ方の値", () => {
    expect(sketchViewModeOf({ code: false, split: false })).toBe("work");
    expect(sketchViewModeOf({ code: false, split: true })).toBe("work");
    expect(sketchViewModeOf({ code: true, split: false })).toBe("overlay");
    expect(sketchViewModeOf({ code: true, split: true })).toBe("split");
  });
});

describe("editorCodeView", () => {
  it("エディタの古い 3 択を読み替える (重ね・操作 → 隠す / 重ね・編集 → 出す・重ね / 分割 → 出す・分ける)", () => {
    expect(editorCodeView("overlay", true)).toEqual({
      code: false,
      split: false,
    });
    expect(editorCodeView("overlay", false)).toEqual({
      code: true,
      split: false,
    });
    expect(editorCodeView("split", false)).toEqual({ code: true, split: true });
  });

  it("隠している間も並べ方は覚えているが、画面には分けて描かない", () => {
    const hidden = editorCodeView("split", true);
    expect(hidden).toEqual({ code: false, split: true });
    expect(effectiveLayout(hidden)).toBe("overlay");
    expect(effectiveLayout({ code: true, split: true })).toBe("split");
  });
});

describe("toggleCode / toggleSplit", () => {
  it("コードを隠して出し直すと、前の並べ方に戻る", () => {
    const split = { code: true, split: true };
    const hidden = toggleCode(split);
    expect(hidden).toEqual({ code: false, split: true });
    expect(toggleCode(hidden)).toEqual(split);
  });

  it("分けるは出している間は並べ方を反転し、隠している間は出して分ける", () => {
    expect(toggleSplit({ code: true, split: false })).toEqual({
      code: true,
      split: true,
    });
    expect(toggleSplit({ code: true, split: true })).toEqual({
      code: true,
      split: false,
    });
    expect(toggleSplit({ code: false, split: false })).toEqual({
      code: true,
      split: true,
    });
    expect(toggleSplit({ code: false, split: true })).toEqual({
      code: true,
      split: true,
    });
  });
});
