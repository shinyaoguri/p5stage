/** 受け取られるまでの版の列の足し方 (#1228 / ADR 1228)。 */

import { describe, expect, it } from "vitest";

import {
  enqueueRun,
  MAX_QUEUED_RUNS,
  MAX_QUEUED_SIZE,
  type QueuedRun,
} from "../src/scripts/sketch/run-queue";

const run = (code: string, explicit = false): QueuedRun => ({
  id: `id-${code.slice(0, 8)}`,
  files: { "sketch.js": code },
  ranAt: 0,
  explicit,
});
const build = (runs: readonly QueuedRun[]) =>
  runs.reduce<readonly QueuedRun[]>(
    (queue, next) => enqueueRun(queue, next),
    []
  );
const codes = (queue: readonly QueuedRun[]) =>
  queue.map(({ files }) => files["sketch.js"]);

describe("enqueueRun", () => {
  it("続く同じ中身は 1 つにまとめ、戻した版は残す", () => {
    expect(codes(build(["A", "A", "B", "A"].map((code) => run(code))))).toEqual(
      ["A", "B", "A"]
    );
  });

  it("同じ中身で保存を押したら、待っている版を急ぎにする。送っている版は変えない", () => {
    const queue = [run("A"), run("B")];
    const pressed = { ...run("B", true), id: "other" };
    expect(enqueueRun(queue, pressed)).toEqual([run("A"), run("B", true)]);
    expect(enqueueRun([run("B")], pressed, run("B").id)).toEqual([run("B")]);
  });

  it("版の数の上限を超えたら、最後の版を新しい中身に置き換える", () => {
    const queue = build(
      Array.from({ length: MAX_QUEUED_RUNS + 3 }, (_, i) => run(String(i)))
    );
    expect(queue).toHaveLength(MAX_QUEUED_RUNS);
    expect(codes(queue).at(-2)).toBe(String(MAX_QUEUED_RUNS - 2));
    expect(codes(queue).at(-1)).toBe(String(MAX_QUEUED_RUNS + 2));
  });

  it("大きさの上限でも置き換える。送っている版は置き換えない", () => {
    const large = (head: string) =>
      run(head.padEnd(MAX_QUEUED_SIZE * 0.6, "."));
    const [a, b, c] = [large("a"), large("b"), large("c")];
    expect(enqueueRun([a], b)).toEqual([b]);
    expect(enqueueRun([a], b, a.id)).toEqual([a, b]);
    expect(enqueueRun([a, b], c, a.id)).toEqual([a, c]);
  });
});
