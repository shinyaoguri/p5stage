/**
 * 人気順のスコア (#201 / ADR 0033 の決定 5)。
 *
 * 式そのものと、Cron が「書き換えが要る作品」を選ぶ線引きを固定する。
 */

import { describe, expect, it } from "vitest";

import {
  planTrendingUpdates,
  trendingScore,
  type TrendingRow,
} from "../src/lib/sketches/trending";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 4, 4, 17);

describe("trendingScore", () => {
  it("いいねも閲覧も無ければ 0", () => {
    expect(trendingScore({ likes: 0, views: 0, createdAt: NOW }, NOW)).toBe(0);
    expect(
      trendingScore({ likes: 0, views: 0, createdAt: NOW - 30 * DAY }, NOW)
    ).toBe(0);
  });

  it("作った直後は (いいね + 閲覧 / 50) / 2 ^ 1.5", () => {
    // 2 ^ 1.5 = 2.828427…
    expect(trendingScore({ likes: 3, views: 100, createdAt: NOW }, NOW)).toBe(
      1.767767
    );
  });

  it("閲覧 50 回はいいね 1 つと同じ重み", () => {
    const createdAt = NOW - 5 * HOUR;
    expect(trendingScore({ likes: 0, views: 50, createdAt }, NOW)).toBe(
      trendingScore({ likes: 1, views: 0, createdAt }, NOW)
    );
  });

  it("経過時間は時間で数え、(経過 + 2) ^ 1.5 で割る", () => {
    // 7 時間前: 9 / (7 + 2) ^ 1.5 = 9 / 27
    expect(
      trendingScore({ likes: 9, views: 0, createdAt: NOW - 7 * HOUR }, NOW)
    ).toBe(0.333333);
  });

  it("同じ数なら新しい作品ほど高い", () => {
    const fresh = trendingScore(
      { likes: 5, views: 200, createdAt: NOW - HOUR },
      NOW
    );
    const day = trendingScore(
      { likes: 5, views: 200, createdAt: NOW - DAY },
      NOW
    );
    const week = trendingScore(
      { likes: 5, views: 200, createdAt: NOW - 7 * DAY },
      NOW
    );
    expect(fresh).toBeGreaterThan(day);
    expect(day).toBeGreaterThan(week);
    expect(week).toBeGreaterThan(0);
  });

  it("古い作品は、新しい作品より多くの反応が無いと上に来ない", () => {
    const old = trendingScore(
      { likes: 20, views: 0, createdAt: NOW - 7 * DAY },
      NOW
    );
    const fresh = trendingScore(
      { likes: 1, views: 0, createdAt: NOW - 2 * HOUR },
      NOW
    );
    expect(fresh).toBeGreaterThan(old);
  });

  it("作った時刻が未来 (時計のずれ) なら作った直後として扱う", () => {
    expect(
      trendingScore({ likes: 3, views: 100, createdAt: NOW + HOUR }, NOW)
    ).toBe(trendingScore({ likes: 3, views: 100, createdAt: NOW }, NOW));
  });

  it("十分に古くなった作品は丸めて 0 に落ちる", () => {
    // 閲覧 1 回だけの作品は、およそ 7 週で 0 になる。
    expect(
      trendingScore({ likes: 0, views: 1, createdAt: NOW - 40 * DAY }, NOW)
    ).toBeGreaterThan(0);
    expect(
      trendingScore({ likes: 0, views: 1, createdAt: NOW - 60 * DAY }, NOW)
    ).toBe(0);
  });

  it("負や有限でない数は 0 として扱う", () => {
    expect(trendingScore({ likes: -5, views: 0, createdAt: NOW }, NOW)).toBe(0);
    expect(
      trendingScore({ likes: Number.NaN, views: 50, createdAt: NOW }, NOW)
    ).toBe(trendingScore({ likes: 1, views: 0, createdAt: NOW }, NOW));
  });
});

describe("planTrendingUpdates", () => {
  function row(overrides: Partial<TrendingRow>): TrendingRow {
    return {
      id: "AAAAAAAAAAAAAAAA",
      likes: 0,
      views: 0,
      createdAt: NOW - DAY,
      score: 0,
      listed: true,
      ...overrides,
    };
  }

  it("値が変わった作品だけを返す", () => {
    const likedScore = trendingScore(
      { likes: 2, views: 0, createdAt: NOW - DAY },
      NOW
    );
    expect(
      planTrendingUpdates(
        [
          row({ id: "Untouched0000000" }),
          row({ id: "Liked00000000000", likes: 2 }),
          row({ id: "Same000000000000", likes: 2, score: likedScore }),
        ],
        NOW
      )
    ).toEqual([{ id: "Liked00000000000", score: likedScore }]);
  });

  it("一覧に出ない作品は 0 に戻す", () => {
    expect(
      planTrendingUpdates(
        [row({ likes: 4, views: 300, score: 0.5, listed: false })],
        NOW
      )
    ).toEqual([{ id: "AAAAAAAAAAAAAAAA", score: 0 }]);
  });

  it("一覧に出ない作品が既に 0 なら書かない", () => {
    expect(
      planTrendingUpdates([row({ likes: 4, listed: false })], NOW)
    ).toEqual([]);
  });

  it("いいねが外されて反応が無くなった作品は 0 に戻す", () => {
    expect(planTrendingUpdates([row({ score: 0.2 })], NOW)).toEqual([
      { id: "AAAAAAAAAAAAAAAA", score: 0 },
    ]);
  });

  it("作品が無ければ何も返さない", () => {
    expect(planTrendingUpdates([], NOW)).toEqual([]);
  });
});
