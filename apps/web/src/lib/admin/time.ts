/**
 * 管理画面の時刻の切り方 (ADR 0025)。
 *
 * 日付・曜日・時は **JST** で数える。利用者の大半が日本にいて、「何時に使われて
 * いるか」を UTC で見ても読み替えが要るだけになるため。JST には夏時間が無いので、
 * 固定の +9 時間で足りる (Intl に頼らず、Workers でも Node でも同じ値になる)。
 */

const JST_OFFSET_MILLIS = 9 * 60 * 60 * 1000;
const DAY_MILLIS = 24 * 60 * 60 * 1000;

/** UTC のミリ秒を JST の壁時計に寄せた Date (getUTC* で JST の値が読める)。 */
function jstClock(epochMillis: number): Date {
  return new Date(epochMillis + JST_OFFSET_MILLIS);
}

/** JST の日付 (`YYYY-MM-DD`)。`daily_stats` のキー。 */
export function jstDayKey(epochMillis: number): string {
  return jstClock(epochMillis).toISOString().slice(0, 10);
}

/** JST の曜日 (0 = 日曜) と時 (0–23)。 */
export function jstWeekdayHour(epochMillis: number): {
  readonly weekday: number;
  readonly hour: number;
} {
  const clock = jstClock(epochMillis);
  return { weekday: clock.getUTCDay(), hour: clock.getUTCHours() };
}

/** `now` から `days` 日前の時刻。「直近 N 日」の下限に使う。 */
export function daysAgo(now: number, days: number): number {
  return now - days * DAY_MILLIS;
}

/** 曜日 × 時の件数表。`grid[weekday][hour]`。 */
export type WeekHourGrid = readonly (readonly number[])[];

/**
 * 時刻の列を曜日 × 時の表に数え上げる。
 *
 * SQL で `strftime` を使って数えない理由: D1 (SQLite) の `strftime` に渡すには
 * 秒へ割って `+9 hours` を足す式が要り、境界の扱いをテストで押さえにくい。
 * 30 日分の保存の時刻を持ってきて、ここで数える方が確かめやすい。
 */
export function countByWeekHour(times: readonly number[]): WeekHourGrid {
  const grid = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
  for (const time of times) {
    const { weekday, hour } = jstWeekdayHour(time);
    grid[weekday]![hour]! += 1;
  }
  return grid;
}

/** JST の日付キー (`YYYY-MM-DD`) の翌日。日次の行が続いているかを見るのに使う。 */
export function nextDayKey(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MILLIS)
    .toISOString()
    .slice(0, 10);
}
