/**
 * まとめて送る版の組の本文 (#913 / ADR 0913)。エディタが組んだものを、受け口が同じ中身に戻す。
 */

import type { SketchFiles } from "@p5stage/shared";
import { describe, expect, it } from "vitest";

import {
  decodeRunGroup,
  encodeRunGroup,
  groupSize,
  MAX_GROUP_BYTES,
  MAX_GROUP_RUNS,
  type GroupedRun,
} from "../src/lib/sketches/run-group";

const NOW = 1_800_000_000_000;
const id = (n: number) =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const run = (n: number, files: SketchFiles, ranAt = NOW): GroupedRun => ({
  id: id(n),
  files,
  ranAt,
});
const HTML = "<!doctype html>\n";

describe("組の本文", () => {
  it("同じ中身は 1 回だけ載せ、受け口で版ごとの一式に戻る", () => {
    const runs = [
      run(1, { "index.html": HTML, "sketch.js": "// a\n" }, NOW - 9000),
      run(2, { "index.html": HTML, "sketch.js": "// b\n" }, NOW - 4000),
      run(3, { "index.html": HTML, "sketch.js": "// a\n" }, NOW),
    ];
    const body = encodeRunGroup("base", runs, true, NOW);
    expect(body).toMatchObject({ baseRevision: "base", urgent: true });
    expect(body.texts).toEqual([HTML, "// a\n", "// b\n"]);

    // 受け口の時計が 1 時間進んでいても、実行の間隔はそのまま。
    const later = NOW + 3_600_000;
    expect(
      decodeRunGroup(JSON.parse(JSON.stringify(body)) as unknown, later)
    ).toEqual({
      kind: "ok",
      runs: runs.map(({ files, ranAt }, index) => ({
        saveId: id(index + 1),
        ranAt: ranAt + 3_600_000,
        files,
      })),
    });
  });

  it("読めない時刻は無いものとし、版は受け取る", () => {
    const body = encodeRunGroup("b", [run(1, { "a.js": "x" })], false, NOW);
    for (const ageMs of [-1, 1e15, "1", null, Number.NaN]) {
      const decoded = decodeRunGroup(
        { ...body, runs: [{ ...body.runs[0], ageMs }] },
        NOW
      );
      expect(decoded).toMatchObject({ kind: "ok", runs: [{ ranAt: null }] });
    }
  });

  it("形の違う本文は断る", () => {
    const good = { id: id(1), ageMs: 0, files: { "a.js": 0 } };
    for (const body of [
      null,
      {},
      { runs: [], texts: [] },
      { runs: [good] },
      { runs: [good], texts: [1] },
      { runs: [null], texts: ["x"] },
      { runs: [{ ...good, id: "x" }], texts: ["x"] },
      { runs: [{ ...good, files: null }], texts: ["x"] },
      { runs: [{ ...good, files: { "a.js": 1 } }], texts: ["x"] },
      { runs: [{ ...good, files: { "a.js": "0" } }], texts: ["x"] },
      { runs: [{ ...good, files: { "a.js": "length" } }], texts: ["x"] },
      { runs: [{ ...good, files: { "a.js": -1 } }], texts: ["x"] },
    ]) {
      expect(decodeRunGroup(body, NOW)).toEqual({ kind: "invalid" });
    }
  });
});

describe("1 組の大きさ", () => {
  it("版の数で切る", () => {
    const runs = Array.from({ length: MAX_GROUP_RUNS + 5 }, (_, n) =>
      run(n, { "a.js": String(n) })
    );
    expect(groupSize(runs)).toBe(MAX_GROUP_RUNS);
    expect(groupSize(runs.slice(0, 3))).toBe(3);
    expect(groupSize([])).toBe(0);
  });

  it("中身の合計で切る。同じ中身は 1 回だけ、日本語はバイトで数える", () => {
    const third = "あ".repeat(Math.floor(MAX_GROUP_BYTES / 9));
    const runs = ["1", "2", "3", "4"].map((n, index) =>
      run(index, { "big.js": n + third, "same.js": "s".repeat(1000) })
    );
    const size = groupSize(runs);
    expect(size).toBe(2);
    const encode = (count: number) =>
      encodeRunGroup("b", runs.slice(0, count), false, NOW);
    // エディタが 1 組に入れた分は、受け口も受け取る。
    expect(decodeRunGroup(encode(size), NOW).kind).toBe("ok");
    expect(decodeRunGroup(encode(size + 1), NOW).kind).toBe("too_large");
  });

  it("1 版だけで上限を超えても、1 版の組として送れる", () => {
    const big = Object.fromEntries(
      Array.from({ length: 6 }, (_, n) => [`${n}.js`, `${n}`.repeat(900_000)])
    );
    const runs = [run(1, big), run(2, { "a.js": "x" })];
    expect(groupSize(runs)).toBe(1);
    const body = encodeRunGroup("b", runs.slice(0, 1), false, NOW);
    expect(decodeRunGroup(body, NOW).kind).toBe("ok");
  });
});
