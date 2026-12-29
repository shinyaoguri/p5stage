import { describe, expect, it } from "vitest";

import { History } from "../src/components/stages/history";

describe("元に戻す・やり直す", () => {
  it("覚えた順に戻り、やり直せる。端では null", () => {
    const history = new History({ x: 0 });
    history.note({ x: 1 });
    history.note({ x: 2 });
    expect([history.undo(), history.undo(), history.undo()]).toEqual([
      { x: 1 },
      { x: 0 },
      null,
    ]);
    expect(history.canUndo).toBe(false);
    expect([history.redo(), history.redo(), history.redo()]).toEqual([
      { x: 1 },
      { x: 2 },
      null,
    ]);
    expect(history.canRedo).toBe(false);
  });

  it("同じ形は 1 回と数えず、やり直せる分も消さない", () => {
    const history = new History({ x: 0 });
    history.note({ x: 1 });
    history.undo();
    expect(history.note({ x: 0 })).toBe(false);
    expect(history.canRedo).toBe(true);
  });

  it("戻してから変えると、やり直せる分は消える", () => {
    const history = new History({ x: 0 });
    history.note({ x: 1 });
    history.undo();
    expect(history.note({ x: 5 })).toBe(true);
    expect(history.redo()).toBeNull();
    expect(history.undo()).toEqual({ x: 0 });
  });

  it("100 回まで戻れる", () => {
    const history = new History(0);
    for (let i = 1; i <= 150; i++) history.note(i);
    let last: number | null = null;
    let steps = 0;
    for (let x = history.undo(); x !== null; x = history.undo()) {
      last = x;
      steps += 1;
    }
    expect([steps, last]).toEqual([100, 50]);
  });
});
