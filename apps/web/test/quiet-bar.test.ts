/**
 * 書いている間は上端の帯を透かす (#504 / ADR 0077 決定 2、#622 / ADR 0097 決定 2-3)。
 *
 * 見るのは打鍵の判定。書く手の動きだけで沈み、ショートカットでは沈まない。戻すきっかけ
 * (帯に乗せる・押す・フォーカスが入る) は DOM のイベントそのもので、E2E
 * (e2e/quiet-bar.spec.ts) が見る。
 */

import { describe, expect, it } from "vitest";

import { quietsBar } from "../src/scripts/editor/quiet-bar";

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
