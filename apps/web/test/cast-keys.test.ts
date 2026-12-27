/** Cast のキー操作 (#873)。Cast が使うキーは作品へ渡さず、渡したキーは押したままにしない。 */

import { describe, expect, it, vi } from "vitest";

import { KeyRelay } from "../src/scripts/cast/key-relay";
import {
  isSketchKey,
  mappingHistory,
  mappingNudge,
} from "../src/scripts/cast/shortcut";

/** `selector` に当たる部品の中。 */
const within = (part: string) => ({
  closest: (selector: string) => (selector.includes(part) ? {} : null),
});
const press = (change: object = {}) =>
  ({
    key: "g",
    code: "KeyG",
    keyCode: 71,
    repeat: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    isComposing: false,
    target: within("body"),
    ...change,
  }) as unknown as KeyboardEvent;

describe("矢印キー", () => {
  it("修飾キー付きと入力欄の中では動かさない", () => {
    const nudge = (change: object) =>
      mappingNudge(press({ key: "ArrowUp", ...change }));
    expect(nudge({})).toEqual({ x: 0, y: -1 });
    expect(nudge({ key: "a" })).toBeNull();
    expect(nudge({ metaKey: true })).toBeNull();
    expect(nudge({ target: within("input") })).toBeNull();
  });
});

describe("作品へ渡すキー", () => {
  it("Cast のキー・Tab・ブラウザのショートカットは渡さない", () => {
    for (const key of ["g", "G", "1", "Enter", "Shift", "PageUp"])
      expect(isSketchKey(press({ key })), key).toBe(true);
    for (const key of [
      "b",
      "B",
      " ",
      "Escape",
      "Tab",
      "ArrowLeft",
      "ArrowUp",
    ]) {
      expect(isSketchKey(press({ key })), key).toBe(false);
      expect(isSketchKey(press({ key, shiftKey: true })), key).toBe(false);
    }
    for (const change of [
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true },
      { isComposing: true },
    ])
      expect(isSketchKey(press(change))).toBe(false);
  });

  it("入力欄で打つ文字と、部品を押す Enter は渡さない", () => {
    expect(isSketchKey(press({ target: within("input") }))).toBe(false);
    const target = within("button");
    expect(isSketchKey(press({ target }))).toBe(true);
    expect(isSketchKey(press({ target, key: "Enter" }))).toBe(false);
  });

  it("離したことは、押し始めを渡したキーだけ必ず渡す", () => {
    const send = vi.fn();
    const relay = new KeyRelay(send);
    const sent = () =>
      send.mock.calls.map(([phase, { key }]) => `${phase} ${key}`);

    relay.up(press());
    relay.down(press({ repeat: true }));
    relay.down(press({ key: "b", code: "KeyB" }));
    relay.up(press({ key: "b", code: "KeyB" }));
    expect(sent()).toEqual([]);

    relay.down(press());
    relay.down(press({ repeat: true }));
    // 押している間に修飾キーや入力欄に移っても、離したことは届く。
    relay.up(press({ ctrlKey: true, target: within("input") }));
    expect(sent()).toEqual(["down g", "down g", "up g"]);

    send.mockClear();
    relay.down(press());
    relay.down(press({ key: "h", code: "KeyH" }));
    relay.release();
    relay.release();
    relay.up(press());
    expect(sent()).toEqual(["down g", "down h", "up g", "up h"]);
  });
});

describe("マッピングの元に戻す・やり直す (#1398)", () => {
  it("⌘Z・⇧⌘Z と、Ctrl+Z・Ctrl+Y を読む", () => {
    const history = (key: string, change = {}) =>
      mappingHistory(press({ key, ...change }));
    expect(history("z", { metaKey: true })).toBe("undo");
    expect(history("Z", { metaKey: true, shiftKey: true })).toBe("redo");
    expect(history("z", { ctrlKey: true })).toBe("undo");
    expect(history("y", { ctrlKey: true })).toBe("redo");
    expect(history("y", { metaKey: true })).toBeNull();
    expect(history("z")).toBeNull();
    expect(history("z", { ctrlKey: true, altKey: true })).toBeNull();
  });
});
