/**
 * 偽 Analytics Engine (`e2e/fake-cloudflare/analytics.ts`) が、実装の聞き方と噛み合って
 * いるか (#201 / ADR 0033)。
 *
 * E2E はこの偽物が返す数で「集計すると作者に閲覧数が出る」を確かめる。偽物が実装の
 * SQL を読めていなかったり、実装が読めない形で返していたりすると、E2E は**本物とは
 * 違う理由で**通ったり落ちたりする。実装の作る SQL と実装の読み取りを、ここで偽物と
 * 直に突き合わせる。
 */

import { describe, expect, it } from "vitest";

import {
  buildViewQuery,
  type DayRange,
  dayRange,
  parseViewRows,
  QUERY_PAGE_SIZE,
  toDailyViews,
} from "../../apps/web/src/lib/sketches/view-fold-plan";
import {
  type FakePoint,
  parseViewQuery,
  readFakePoints,
  runViewQuery,
} from "../fake-cloudflare/analytics";

const A = "AAAAAAAAAAAAAAAA";
const B = "BBBBBBBBBBBBBBBB";
const C = "CCCCCCCCCCCCCCCC";

/** 実装が集計する 1 日の範囲。 */
function rangeOf(day: string): DayRange {
  const found = dayRange(day);
  if (found === null) throw new Error(`範囲を作れません: ${day}`);
  return found;
}

const range = rangeOf("2026-12-03");
const { from, to } = range;

function point(
  sketchId: string,
  visitor: string,
  timestamp: number,
  sampleInterval = 1
): FakePoint {
  return { sketchId, visitor, timestamp, sampleInterval };
}

describe("parseViewQuery", () => {
  it("実装が作る SQL から、範囲とページの位置を読める", () => {
    expect(parseViewQuery(buildViewQuery(range, 0, QUERY_PAGE_SIZE))).toEqual({
      from,
      to,
      limit: QUERY_PAGE_SIZE,
      offset: 0,
    });
    expect(parseViewQuery(buildViewQuery(range, 200, 100))).toEqual({
      from,
      to,
      limit: 100,
      offset: 200,
    });
  });

  it("知らない形の SQL は読まない (黙って空を返さない)", () => {
    expect(parseViewQuery("SHOW TABLES")).toBeNull();
    expect(
      parseViewQuery("SELECT index1, COUNT() FROM p5stage_sketch_views")
    ).toBeNull();
  });
});

describe("runViewQuery", () => {
  /** 実装の SQL で偽物に聞き、実装の読み取りで読む。 */
  function ask(points: readonly FakePoint[], offset = 0, limit = 100) {
    const query = parseViewQuery(buildViewQuery(range, offset, limit));
    if (query === null) throw new Error("SQL を読めません");
    // 本物と同じく JSON を経由させる (数字が文字列で渡る)。
    return parseViewRows(
      JSON.parse(JSON.stringify(runViewQuery(points, query)))
    );
  }

  it("範囲の中の点だけを、作品ごとに数える (from 以上 to 未満)", () => {
    const parsed = ask([
      point(A, "v1", from),
      point(A, "v2", to - 1),
      point(A, "v3", from - 1),
      point(A, "v4", to),
      point(B, "v1", from + 10),
    ]);
    expect(parsed?.rows).toEqual([
      { sketchId: A, events: 2, points: 2, visitors: 2 },
      { sketchId: B, events: 1, points: 1, visitors: 1 },
    ]);
  });

  it("同じ人の重複は種類数で 1 人にまとめられ、実装はそれを閲覧数として読む", () => {
    const parsed = ask([
      point(A, "v1", from + 1),
      point(A, "v1", from + 2),
      point(A, "v2", from + 3),
    ]);
    expect(toDailyViews(parsed?.rows ?? [])).toEqual([{ id: A, views: 2 }]);
  });

  it("間引かれた点は _sample_interval の合計で数える", () => {
    const parsed = ask([
      point(A, "v1", from + 1, 10),
      point(A, "v2", from, 10),
    ]);
    expect(parsed?.rows).toEqual([
      { sketchId: A, events: 20, points: 2, visitors: 2 },
    ]);
    expect(toDailyViews(parsed?.rows ?? [])).toEqual([{ id: A, views: 20 }]);
  });

  it("作品 ID の順に並べ、LIMIT と OFFSET でページを切る", () => {
    const points = [
      point(C, "v", from),
      point(A, "v", from),
      point(B, "v", from),
    ];
    expect(ask(points, 0, 2)?.rows.map((row) => row.sketchId)).toEqual([A, B]);
    expect(ask(points, 2, 2)?.rows.map((row) => row.sketchId)).toEqual([C]);
    expect(ask(points, 0, 2)?.received).toBe(2);
  });

  it("点が無ければ空 (実装は失敗と区別して読む)", () => {
    expect(ask([])).toEqual({ rows: [], received: 0 });
  });
});

describe("readFakePoints", () => {
  it("作品 ID を口のパスから付け、間引きは既定で 1", () => {
    expect(
      readFakePoints(A, { points: [{ visitor: "v1", timestamp: 100 }] })
    ).toEqual([point(A, "v1", 100)]);
  });

  it("読めないものが 1 つでもあれば受け取らない", () => {
    expect(readFakePoints(A, {})).toBeNull();
    expect(readFakePoints(A, { points: [{ visitor: "v1" }] })).toBeNull();
    expect(
      readFakePoints(A, {
        points: [{ visitor: "v1", timestamp: 1, sampleInterval: 0 }],
      })
    ).toBeNull();
  });
});
