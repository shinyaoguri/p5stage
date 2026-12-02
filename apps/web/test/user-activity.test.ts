/**
 * ユーザーページの活動グラフの格子 (GitHub の「草」に倣う)。
 *
 * ここで見るのは、格子が今日で終わる 53 週になること、濃さが本人の最多に
 * 合わせて決まること、格子の外の日を数えないこと、日付が東京の暦日で区切られること。
 */

import { describe, expect, it } from "vitest";

import {
  ACTIVITY_WEEKS,
  activityLevel,
  activityStartDate,
  buildActivityGrid,
  tokyoDate,
  tokyoDayStartMs,
} from "../src/lib/users/activity";

/** 2026-12-02 は水曜日。 */
const TODAY = "2026-12-02";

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

describe("activityStartDate", () => {
  it("52 週前の週の日曜から始まる", () => {
    const start = activityStartDate(TODAY);
    expect(new Date(`${start}T00:00:00Z`).getUTCDay()).toBe(0);
    // 今日の週の日曜 (11/29) から 52 週前。
    expect(start).toBe("2025-11-30");
  });

  it("今日が日曜なら今日の列が最後の列の先頭になる", () => {
    expect(activityStartDate("2026-11-29")).toBe("2025-11-30");
  });
});

describe("activityLevel", () => {
  it("0 回は 0、最多は 4", () => {
    expect(activityLevel(0, 10)).toBe(0);
    expect(activityLevel(10, 10)).toBe(4);
  });

  it("1 回でもあれば 1 以上 (多い人の中でも消えない)", () => {
    expect(activityLevel(1, 100)).toBe(1);
  });

  it("最多を 4 等分した境界で段が上がる", () => {
    expect(activityLevel(25, 100)).toBe(1);
    expect(activityLevel(26, 100)).toBe(2);
    expect(activityLevel(50, 100)).toBe(2);
    expect(activityLevel(51, 100)).toBe(3);
    expect(activityLevel(75, 100)).toBe(3);
    expect(activityLevel(76, 100)).toBe(4);
  });

  it("最多が 0 なら何も塗らない", () => {
    expect(activityLevel(0, 0)).toBe(0);
  });
});

describe("buildActivityGrid", () => {
  it("53 週 × 7 日で、今日より先のマスは空ける", () => {
    const grid = buildActivityGrid(new Map(), TODAY);

    expect(grid.weeks).toHaveLength(ACTIVITY_WEEKS);
    for (const week of grid.weeks) expect(week).toHaveLength(7);

    const last = grid.weeks.at(-1) ?? [];
    // 水曜 (行 3) が今日、木〜土は未来。
    expect(last[3]?.date).toBe(TODAY);
    expect(last.slice(4)).toEqual([null, null, null]);
    expect(grid.weeks[0]?.[0]?.date).toBe(grid.startDate);
  });

  it("保存の無い人は合計 0 で全マスが 0", () => {
    const grid = buildActivityGrid(new Map(), TODAY);

    expect(grid.total).toBe(0);
    const levels = grid.weeks.flat().flatMap((cell) => cell?.level ?? []);
    expect(new Set(levels)).toEqual(new Set([0]));
  });

  it("回数をマスに置き、最多の日を 4 にする", () => {
    const grid = buildActivityGrid(
      new Map([
        ["2026-12-01", 8],
        ["2026-11-30", 1],
      ]),
      TODAY
    );

    const cells = grid.weeks.flat();
    const byDate = new Map(cells.flatMap((c) => (c ? [[c.date, c]] : [])));
    expect(byDate.get("2026-12-01")).toEqual({
      date: "2026-12-01",
      count: 8,
      level: 4,
    });
    expect(byDate.get("2026-11-30")?.level).toBe(1);
    expect(grid.total).toBe(9);
  });

  it("格子の外の日 (1 年より前・未来) は合計にも最多にも入れない", () => {
    const grid = buildActivityGrid(
      new Map([
        ["2025-11-29", 100], // 格子の始まりの前日
        ["2026-12-03", 100], // 明日
        ["2026-12-02", 2],
      ]),
      TODAY
    );

    expect(grid.total).toBe(2);
    const today = grid.weeks.flat().find((cell) => cell?.date === TODAY);
    expect(today?.level).toBe(4);
  });

  it("月の見出しは 1 日を含む列に置き、年をまたいでも 1〜12 で並ぶ", () => {
    const grid = buildActivityGrid(new Map(), TODAY);

    const months = grid.months.map((m) => m.month);
    // 最初の列 (11/30〜) は 12/1 を含むので 12 月。最後の列も 12/1 を含む。
    expect(months).toEqual([12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

    const januaryColumn = grid.months[1]?.column ?? -1;
    const januaryWeek = (grid.weeks[januaryColumn] ?? []).map(
      (cell) => cell?.date
    );
    expect(januaryWeek).toContain("2026-01-01");
  });

  it("最初の列が月の途中で、次の月の見出しと詰まるなら最初の見出しを落とす", () => {
    // 2026-11-18 (水) → 始まりは 2025-11-16。12 月の見出しは 2 列目に来るので、
    // 0 列目の「11 月」とは字が重なる。
    const grid = buildActivityGrid(new Map(), "2026-11-18");

    expect(grid.startDate).toBe("2025-11-16");
    expect(grid.months[0]).toEqual({ column: 2, month: 12 });
  });
});
