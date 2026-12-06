/**
 * ユーザーページの活動 (月ごとの作品年表 — #322)。
 *
 * ここで見るのは、年表が今月で終わる 12 か月になること、作品が東京の暦で
 * 最初に保存した月の列に入ること、1 列に絵で出す数の上限と溢れた件数、
 * 範囲の外の作品を数えないこと。
 */

import { describe, expect, it } from "vitest";

import {
  buildActivityTimeline,
  TIMELINE_MONTHS,
  TIMELINE_VISIBLE_WORKS,
  timelineStartDate,
  tokyoDate,
  tokyoDayStartMs,
  type TimelineEntry,
} from "../src/lib/users/activity";

const TODAY = "2026-12-02";

/** 東京のその時刻 (`YYYY-MM-DDTHH:MM`) に最初に保存した作品。 */
function savedAt(tokyo: string, work: string): TimelineEntry<string> {
  return {
    firstSavedAt: Date.parse(`${tokyo}:00+09:00`),
    work,
  };
}

describe("tokyoDate / tokyoDayStartMs", () => {
  it("UTC で前日の 15 時 (東京の 0 時) から東京の日付になる", () => {
    expect(tokyoDate(Date.parse("2026-12-01T14:59:59Z"))).toBe("2026-12-01");
    expect(tokyoDate(Date.parse("2026-12-01T15:00:00Z"))).toBe("2026-12-02");
  });

  it("東京のその日の 0 時を UTC で返す", () => {
    expect(tokyoDayStartMs("2026-12-02")).toBe(
      Date.parse("2026-12-01T15:00:00Z")
    );
  });
});

describe("timelineStartDate", () => {
  it("今月を含めて 12 か月前の月の 1 日から始まる", () => {
    expect(timelineStartDate(TODAY)).toBe("2026-01-01");
  });

  it("年の途中なら前の年にまたがる", () => {
    expect(timelineStartDate("2026-03-31")).toBe("2025-04-01");
  });
});

describe("buildActivityTimeline", () => {
  it("作品が無くても今月で終わる 12 列が出る", () => {
    const timeline = buildActivityTimeline([], "2026-03-15");

    expect(timeline.total).toBe(0);
    expect(timeline.months).toHaveLength(TIMELINE_MONTHS);
    expect(timeline.months[0]).toEqual({
      year: 2025,
      month: 4,
      works: [],
      overflow: 0,
    });
    expect(timeline.months.at(-1)).toMatchObject({ year: 2026, month: 3 });
    // 年をまたいでも 1 か月ずつ並ぶ。
    expect(timeline.months.map((m) => m.month)).toEqual([
      4, 5, 6, 7, 8, 9, 10, 11, 12, 1, 2, 3,
    ]);
  });

  it("月末の東京 23:59 と翌月 0:00 は別の月の列に入る", () => {
    const timeline = buildActivityTimeline(
      [savedAt("2026-10-31T23:59", "oct"), savedAt("2026-11-01T00:00", "nov")],
      TODAY
    );

    const byMonth = new Map(timeline.months.map((m) => [m.month, m.works]));
    expect(byMonth.get(10)).toEqual(["oct"]);
    expect(byMonth.get(11)).toEqual(["nov"]);
    expect(timeline.total).toBe(2);
  });

  it("列の中は最初の保存が新しい順に並ぶ (入力の順に頼らない)", () => {
    const timeline = buildActivityTimeline(
      [
        savedAt("2026-12-01T10:00", "older"),
        savedAt("2026-12-02T10:00", "newer"),
      ],
      TODAY
    );

    expect(timeline.months.at(-1)?.works).toEqual(["newer", "older"]);
  });

  it(`ちょうど ${TIMELINE_VISIBLE_WORKS} 作品なら溢れない`, () => {
    const entries = Array.from({ length: TIMELINE_VISIBLE_WORKS }, (_, i) =>
      savedAt(`2026-06-0${i + 1}T12:00`, `w${i}`)
    );
    const june = buildActivityTimeline(entries, TODAY).months.find(
      (m) => m.month === 6
    );

    expect(june?.works).toHaveLength(TIMELINE_VISIBLE_WORKS);
    expect(june?.overflow).toBe(0);
  });

  it("上限を超えた分は絵に出さず件数で持つ", () => {
    const entries = Array.from({ length: TIMELINE_VISIBLE_WORKS + 1 }, (_, i) =>
      savedAt(`2026-06-0${i + 1}T12:00`, `w${i}`)
    );
    const timeline = buildActivityTimeline(entries, TODAY);
    const june = timeline.months.find((m) => m.month === 6);

    expect(june?.works).toHaveLength(TIMELINE_VISIBLE_WORKS);
    // 新しい順に残すので、いちばん古い w0 が溢れる。
    expect(june?.works).not.toContain("w0");
    expect(june?.overflow).toBe(1);
    // 溢れた作品も合計には数える。
    expect(timeline.total).toBe(TIMELINE_VISIBLE_WORKS + 1);
  });

  it("範囲の外 (最初の月より前・今日より後) の作品は数えない", () => {
    const timeline = buildActivityTimeline(
      [
        savedAt("2025-12-31T23:59", "before"),
        savedAt("2026-01-01T00:00", "first"),
        savedAt("2026-12-03T00:00", "tomorrow"),
      ],
      TODAY
    );

    expect(timeline.total).toBe(1);
    expect(timeline.months[0]?.works).toEqual(["first"]);
    expect(timeline.months.flatMap((m) => m.works)).toEqual(["first"]);
  });
});
