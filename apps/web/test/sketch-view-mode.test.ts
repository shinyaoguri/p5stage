/**
 * 表示モードの決め方 (#321 → #466 / ADR 0079 → #633 / ADR 0099 決定 4 → #1181 / ADR 1181)。
 * URL の有効な指定 → 既定 (作品)。覚えるのは並べ方だけ。ADR 0052 の頃の値は読み替える。
 * 見え方は「コード」(出す / 隠す) と「分ける」の 2 値で、作品ページの値とエディタの
 * 古い 3 択はそこへ読み替える。
 */

import { describe, expect, it } from "vitest";

import {
  DEFAULT_SKETCH_VIEW_MODE,
  editorCodeView,
  effectiveLayout,
  resolveSketchCodeView,
  sketchViewModeFromUrl,
  sketchViewModeOf,
  toggleCode,
  toggleSplit,
} from "../src/lib/sketches/view-mode";

describe("sketchViewModeFromUrl", () => {
  it("今の値はそのまま返す", () => {
    expect(sketchViewModeFromUrl("?view=work")).toBe("work");
    expect(sketchViewModeFromUrl("?view=split")).toBe("split");
    expect(sketchViewModeFromUrl("?rev=abc&view=overlay")).toBe("overlay");
  });

  it("ADR 0052 の頃の値は読み替える (重ね・操作 → 作品、重ね・読む → 重ね)", () => {
    expect(sketchViewModeFromUrl("?view=interact")).toBe("work");
    expect(sketchViewModeFromUrl("?view=read")).toBe("overlay");
  });

  it("指定が無いか正しくない値なら、指定なし (null)", () => {
    expect(sketchViewModeFromUrl("")).toBeNull();
    expect(sketchViewModeFromUrl("?rev=abc")).toBeNull();
    expect(sketchViewModeFromUrl("?view=")).toBeNull();
    expect(sketchViewModeFromUrl("?view=stacked")).toBeNull();
    expect(sketchViewModeFromUrl("?view=SPLIT")).toBeNull();
    // 読み替えの表の継承したキーを値と取り違えない
    expect(sketchViewModeFromUrl("?view=toString")).toBeNull();
    expect(sketchViewModeFromUrl("?view=constructor")).toBeNull();
  });
});

describe("resolveSketchCodeView", () => {
  it("既定はコードを隠し、並べ方は重ね", () => {
    expect(DEFAULT_SKETCH_VIEW_MODE).toBe("work");
    expect(resolveSketchCodeView("", null)).toEqual({
      code: false,
      split: false,
    });
  });

  it("並べ方を覚えていても、指定の無い URL はコードを隠して始める (出したときに使う)", () => {
    for (const search of ["", "?rev=abc"]) {
      expect(resolveSketchCodeView(search, "split")).toEqual({
        code: false,
        split: true,
      });
      expect(resolveSketchCodeView(search, "overlay")).toEqual({
        code: false,
        split: false,
      });
    }
    // 覚えた並べ方が正しくなければ重ね。
    expect(resolveSketchCodeView("", "stacked")).toEqual({
      code: false,
      split: false,
    });
  });

  it("有効な ?view= は、出し入れも並べ方も指定どおり", () => {
    expect(resolveSketchCodeView("?view=overlay", "split")).toEqual({
      code: true,
      split: false,
    });
    expect(resolveSketchCodeView("?view=split", null)).toEqual({
      code: true,
      split: true,
    });
    expect(resolveSketchCodeView("?view=read", "split")).toEqual({
      code: true,
      split: false,
    });
  });

  it("コードを隠す指定は並べ方を持たないので、覚えた並べ方を使う", () => {
    for (const search of ["?view=work", "?view=interact"]) {
      expect(resolveSketchCodeView(search, "split")).toEqual({
        code: false,
        split: true,
      });
    }
  });

  it("正しくない ?view= は、指定の無い URL と同じ", () => {
    for (const search of ["?view=", "?view=stacked", "?view=SPLIT"]) {
      for (const arrangement of [null, "overlay", "split"]) {
        expect(resolveSketchCodeView(search, arrangement)).toEqual(
          resolveSketchCodeView("", arrangement)
        );
      }
    }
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
