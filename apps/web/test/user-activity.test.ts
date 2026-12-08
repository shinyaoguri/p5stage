/**
 * ユーザーページの活動 (月ごとの作品年表 — #322 / #388)。
 *
 * ここで見るのは、年表が今月で終わる 12 か月になること、作品が東京の暦で
 * 最初に保存した月の列に新作として入ること、後の月の保存が手を入れた作品として
 * 1 か月 1 回まで入ること、1 列にサムネイルで出す数の上限と溢れた件数、範囲の外の保存を
 * 数えないこと。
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

/** 東京の時刻 (`YYYY-MM-DDTHH:MM`) を UTC のミリ秒で。 */
function tokyo(at: string): number {
  return Date.parse(`${at}:00+09:00`);
}

/**
 * 東京のその時刻に最初に保存し、`later` の時刻にも版を保存した作品。
 * `savedAt` には D1 と同じく最初の保存も含める。
 */
function savedAt(
  first: string,
  work: string,
  later: readonly string[] = []
): TimelineEntry<string> {
  return {
    firstSavedAt: tokyo(first),
    savedAt: [first, ...later].map((at) => tokyo(at)),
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
    expect(timeline.revisedTotal).toBe(0);
    expect(timeline.months[0]).toEqual({
      year: 2025,
      month: 4,
      created: [],
      revised: [],
      createdCount: 0,
      revisedCount: 0,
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

    const byMonth = new Map(timeline.months.map((m) => [m.month, m.created]));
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

    expect(timeline.months.at(-1)?.created).toEqual(["newer", "older"]);
  });

  it(`ちょうど ${TIMELINE_VISIBLE_WORKS} 作品なら溢れない`, () => {
    const entries = Array.from({ length: TIMELINE_VISIBLE_WORKS }, (_, i) =>
      savedAt(`2026-06-0${i + 1}T12:00`, `w${i}`)
    );
    const june = buildActivityTimeline(entries, TODAY).months.find(
      (m) => m.month === 6
    );

    expect(june?.created).toHaveLength(TIMELINE_VISIBLE_WORKS);
    expect(june?.overflow).toBe(0);
  });

  it("上限を超えた分はサムネイルに出さず件数で持つ", () => {
    const entries = Array.from({ length: TIMELINE_VISIBLE_WORKS + 1 }, (_, i) =>
      savedAt(`2026-06-0${i + 1}T12:00`, `w${i}`)
    );
    const timeline = buildActivityTimeline(entries, TODAY);
    const june = timeline.months.find((m) => m.month === 6);

    expect(june?.created).toHaveLength(TIMELINE_VISIBLE_WORKS);
    // 新しい順に残すので、いちばん古い w0 が溢れる。
    expect(june?.created).not.toContain("w0");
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
    expect(timeline.months[0]?.created).toEqual(["first"]);
    expect(timeline.months.flatMap((m) => m.created)).toEqual(["first"]);
  });
});

describe("buildActivityTimeline: 手を入れた作品", () => {
  const byMonth = (
    timeline: ReturnType<typeof buildActivityTimeline<string>>
  ) => new Map(timeline.months.map((m) => [m.month, m]));

  it("前の月に作って今月保存した作品は、元の月に新作・今月に手を入れた作品として出る", () => {
    const timeline = buildActivityTimeline(
      [savedAt("2026-09-10T12:00", "old", ["2026-12-01T09:00"])],
      TODAY
    );
    const months = byMonth(timeline);

    expect(months.get(9)).toMatchObject({ created: ["old"], revised: [] });
    expect(months.get(12)).toMatchObject({
      created: [],
      revised: ["old"],
      createdCount: 0,
      revisedCount: 1,
    });
    expect(timeline.total).toBe(1);
    expect(timeline.revisedTotal).toBe(1);
  });

  it("同じ月に何度保存しても手を入れた作品は 1 回、月が違えばそれぞれに出る", () => {
    const timeline = buildActivityTimeline(
      [
        savedAt("2026-09-10T12:00", "old", [
          "2026-11-01T09:00",
          "2026-11-15T09:00",
          "2026-11-30T23:59",
          "2026-12-01T00:00",
        ]),
      ],
      TODAY
    );
    const months = byMonth(timeline);

    expect(months.get(11)?.revised).toEqual(["old"]);
    expect(months.get(12)?.revised).toEqual(["old"]);
    // 2 か月に出ても、手を入れた作品の数は作品で数える。
    expect(timeline.revisedTotal).toBe(1);
  });

  it("作った月の保存は手を入れた作品にしない", () => {
    const timeline = buildActivityTimeline(
      [savedAt("2026-12-01T09:00", "new", ["2026-12-02T09:00"])],
      TODAY
    );

    expect(timeline.months.at(-1)).toMatchObject({
      created: ["new"],
      revised: [],
      revisedCount: 0,
    });
    expect(timeline.revisedTotal).toBe(0);
  });

  it("範囲より前に作って範囲内で直した作品は、手を入れた作品にだけ出て新作に数えない", () => {
    const timeline = buildActivityTimeline(
      [
        {
          firstSavedAt: tokyo("2024-05-01T12:00"),
          // D1 は範囲内の保存だけを返す。
          savedAt: [tokyo("2026-01-01T00:00")],
          work: "ancient",
        },
      ],
      TODAY
    );

    expect(timeline.total).toBe(0);
    expect(timeline.revisedTotal).toBe(1);
    expect(timeline.months[0]?.revised).toEqual(["ancient"]);
    expect(timeline.months.flatMap((m) => m.created)).toEqual([]);
  });

  it("範囲の外の保存 (最初の月より前・今日より後) は手を入れた作品にしない", () => {
    const timeline = buildActivityTimeline(
      [
        {
          firstSavedAt: tokyo("2024-05-01T12:00"),
          savedAt: [tokyo("2025-12-31T23:59"), tokyo("2026-12-03T00:00")],
          work: "outside",
        },
      ],
      TODAY
    );

    expect(timeline.revisedTotal).toBe(0);
    expect(timeline.months.flatMap((m) => m.revised)).toEqual([]);
  });

  it("手を入れた作品はその月の最後の保存が新しい順に並ぶ", () => {
    const timeline = buildActivityTimeline(
      [
        // 早く手を付けたが、月の終わりにもう一度保存した。
        savedAt("2026-08-01T12:00", "a", [
          "2026-12-01T08:00",
          "2026-12-02T20:00",
        ]),
        savedAt("2026-08-02T12:00", "b", ["2026-12-02T10:00"]),
      ],
      TODAY
    );

    expect(timeline.months.at(-1)?.revised).toEqual(["a", "b"]);
  });

  it("サムネイルの枠は新作が優先で、出しきれなかった分は種類を問わず +n に入る", () => {
    const created = Array.from({ length: TIMELINE_VISIBLE_WORKS - 1 }, (_, i) =>
      savedAt(`2026-12-01T1${i}:00`, `new${i}`)
    );
    const revised = [0, 1].map((i) =>
      savedAt(`2026-07-0${i + 1}T12:00`, `old${i}`, [`2026-12-02T0${i}:00`])
    );
    const december = buildActivityTimeline(
      [...revised, ...created],
      TODAY
    ).months.at(-1);

    expect(december?.created).toHaveLength(TIMELINE_VISIBLE_WORKS - 1);
    // 残った 1 枠に、最後の保存が新しい old1 が入る。
    expect(december?.revised).toEqual(["old1"]);
    expect(december?.createdCount).toBe(TIMELINE_VISIBLE_WORKS - 1);
    expect(december?.revisedCount).toBe(2);
    expect(december?.overflow).toBe(1);
  });

  it("新作で枠が埋まった月は、手を入れた作品をサムネイルに出さず件数にだけ入れる", () => {
    const created = Array.from({ length: TIMELINE_VISIBLE_WORKS }, (_, i) =>
      savedAt(`2026-12-01T1${i}:00`, `new${i}`)
    );
    const december = buildActivityTimeline(
      [...created, savedAt("2026-07-01T12:00", "old", ["2026-12-02T00:00"])],
      TODAY
    ).months.at(-1);

    expect(december?.revised).toEqual([]);
    expect(december?.revisedCount).toBe(1);
    expect(december?.overflow).toBe(1);
  });
});
