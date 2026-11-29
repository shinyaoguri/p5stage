/**
 * 管理画面の純ロジック (ADR 0025)。
 *
 * 見るのは 2 つ。許可リストが**読めない値で開かないこと**と、JST の切り方が
 * 日付の境界 (UTC 15:00) で正しく繰り上がること。
 */

import { describe, expect, it } from "vitest";

import { parseAdminIds } from "../src/lib/admin/admin-ids";
import { formatBytes, formatPercent, intensity } from "../src/lib/admin/format";
import {
  countByWeekHour,
  jstDayKey,
  jstWeekdayHour,
} from "../src/lib/admin/time";

describe("parseAdminIds", () => {
  it("カンマ区切りの数値 ID を読む (空白は許す)", () => {
    expect([...parseAdminIds("123, 456 ,789")]).toEqual([123, 456, 789]);
  });

  it("未設定・空は誰も管理者にしない", () => {
    expect(parseAdminIds(undefined).size).toBe(0);
    expect(parseAdminIds("").size).toBe(0);
    expect(parseAdminIds(" , ").size).toBe(0);
  });

  it("ID に見えないものは捨てる (login・符号・小数・先頭の 0)", () => {
    expect([...parseAdminIds("octocat,-1,1.5,0,007,1e3,42")]).toEqual([42]);
  });

  it("安全な整数を超える値は捨てる", () => {
    expect(parseAdminIds("99999999999999999999").size).toBe(0);
  });

  it("重複は 1 つにまとめる", () => {
    expect(parseAdminIds("5,5").size).toBe(1);
  });
});

describe("JST の切り方", () => {
  // 2026-11-28 (土) 14:59:59 UTC = 2026-11-28 23:59:59 JST
  const beforeMidnight = Date.UTC(2026, 10, 28, 14, 59, 59);
  // 2026-11-28 (土) 15:00:00 UTC = 2026-11-29 (日) 00:00:00 JST
  const midnight = Date.UTC(2026, 10, 28, 15, 0, 0);

  it("UTC 15:00 で JST の日付が繰り上がる", () => {
    expect(jstDayKey(beforeMidnight)).toBe("2026-11-28");
    expect(jstDayKey(midnight)).toBe("2026-11-29");
  });

  it("曜日と時も JST で読む", () => {
    expect(jstWeekdayHour(beforeMidnight)).toEqual({ weekday: 6, hour: 23 });
    expect(jstWeekdayHour(midnight)).toEqual({ weekday: 0, hour: 0 });
  });

  it("曜日 × 時の表に数え上げる", () => {
    const grid = countByWeekHour([beforeMidnight, midnight, midnight]);
    expect(grid).toHaveLength(7);
    expect(grid.every((row) => row.length === 24)).toBe(true);
    expect(grid[6]![23]).toBe(1);
    expect(grid[0]![0]).toBe(2);
    expect(grid.flat().reduce((a, b) => a + b, 0)).toBe(3);
  });
});

describe("数字の見せ方", () => {
  it("バイト数を 1024 進で縮める", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(1.5 * 1024 * 1024)).toBe("1.5 MB");
    expect(formatBytes(250 * 1024 * 1024)).toBe("250 MB");
  });

  it("百分率は分母が 0 なら出さない", () => {
    expect(formatPercent(1, 4)).toBe("25.0%");
    expect(formatPercent(1, 0)).toBe("—");
  });

  it("濃淡は 0 件を必ず 0 にし、最大を 1 にする", () => {
    expect(intensity(0, 10)).toBe(0);
    expect(intensity(5, 10)).toBe(0.5);
    expect(intensity(10, 10)).toBe(1);
    expect(intensity(3, 0)).toBe(0);
  });
});
