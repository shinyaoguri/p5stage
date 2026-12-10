/**
 * 書いている間は上端の帯を沈める (#504 / ADR 0077 決定 2)。
 *
 * 見るのは 2 つの判定。打鍵のうち書く手の動きだけで沈み (ショートカットでは沈まない)、
 * ポインタが画面上で実際に動いたときだけ戻る (座標の変わらない合成の mousemove では
 * 戻らない)。DOM に繋ぐ部分は E2E (e2e/quiet-bar.spec.ts) が見る。
 */

import { describe, expect, it } from "vitest";

import { pointerMoved, quietsBar } from "../src/scripts/editor/quiet-bar";

const key = (
  name: string,
  modifiers: Partial<{
    metaKey: boolean;
    ctrlKey: boolean;
    altKey: boolean;
  }> = {}
) => ({
  key: name,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  ...modifiers,
});

describe("quietsBar", () => {
  it("文字・改行・消去・矢印の打鍵で沈む", () => {
    for (const name of [
      "a",
      "A",
      " ",
      "Enter",
      "Backspace",
      "ArrowDown",
      "Process",
    ]) {
      expect(quietsBar(key(name))).toBe(true);
    }
  });

  it("修飾キー付きのショートカットでは沈まない", () => {
    expect(quietsBar(key("s", { metaKey: true }))).toBe(false);
    expect(quietsBar(key("s", { ctrlKey: true }))).toBe(false);
    expect(quietsBar(key("\\", { altKey: true }))).toBe(false);
  });

  it("修飾キーだけを押しても沈まない", () => {
    for (const name of ["Meta", "Control", "Alt", "Shift", "CapsLock"]) {
      expect(quietsBar(key(name))).toBe(false);
    }
  });
});

describe("pointerMoved", () => {
  it("画面上の座標が変われば動いたと数える", () => {
    const before = { screenX: 100, screenY: 200 };
    expect(pointerMoved(before, { screenX: 101, screenY: 200 })).toBe(true);
    expect(pointerMoved(before, { screenX: 100, screenY: 199 })).toBe(true);
  });

  it("座標が同じなら動いていない (スクロールで合成された mousemove)", () => {
    const before = { screenX: 100, screenY: 200 };
    expect(pointerMoved(before, { screenX: 100, screenY: 200 })).toBe(false);
  });

  it("初めて知った位置は動いたと数えない", () => {
    expect(pointerMoved(null, { screenX: 0, screenY: 0 })).toBe(false);
  });
});
