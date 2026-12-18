/**
 * 体感の計測の集計 (#985)。
 *
 * 見るのは、**取れなかった回が数として残る**こと。補完が効き始めるまでは取れない回があり、
 * 取れた回だけの中央値では「5 回中 2 回が取れなかった」が表から消える。観測の回数 (k/N) が
 * 取れなかった回を数えなくなったり、取れなかった回を中央値に混ぜたりすると、前後の比較で
 * 「取れた回が減った」と「速くなった」を区別できなくなる。
 */

import { describe, expect, it } from "vitest";

import {
  formatMs,
  formatObserved,
  formatRuns,
  median,
  summarizeObserved,
} from "../perf-summary";

describe("summarizeObserved", () => {
  it("全回取れたら、観測は N/N で中央値は全回から出す", () => {
    const summary = summarizeObserved([1589, 1508, 1432, 1451, 1493]);
    expect(summary).toEqual({ observed: 5, runs: 5, median: 1493 });
    expect(formatObserved(summary)).toBe("観測 5/5");
  });

  it("取れなかった回は観測の回数から外れ、中央値は取れた回だけから出す", () => {
    const summary = summarizeObserved([1720, null, null, 1874, 1902]);
    expect(summary).toEqual({ observed: 3, runs: 5, median: 1874 });
    expect(formatObserved(summary)).toBe("観測 3/5");
  });

  it("1 回も取れなければ、観測は 0/N で中央値は無い", () => {
    const summary = summarizeObserved([null, null, null, null, null]);
    expect(summary).toEqual({ observed: 0, runs: 5, median: null });
    expect(formatObserved(summary)).toBe("観測 0/5");
    expect(formatMs(summary.median)).toBe("取れず");
  });

  it("取れた回が偶数なら、真ん中の 2 つの平均を中央値にする", () => {
    expect(summarizeObserved([null, 4825, 4959, null, 4853, 5000])).toEqual({
      observed: 4,
      runs: 6,
      median: (4853 + 4959) / 2,
    });
  });
});

describe("median", () => {
  it("並びの順に依らない", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  it("空の並びには中央値を作らない", () => {
    expect(() => median([])).toThrow();
  });
});

describe("formatRuns", () => {
  it("各回を測った順に並べ、取れなかった回を未観測と書く", () => {
    expect(formatRuns([4825, null, 4959])).toBe("4825、未観測、4959");
  });
});

describe("formatMs", () => {
  it("取れた値はミリ秒で書く", () => {
    expect(formatMs(320)).toBe("320ms");
  });
});
