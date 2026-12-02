/**
 * ユーザーページの活動グラフ (GitHub のプロフィールの「草」に倣う)。
 *
 * D1 にも DOM にも触らない純ロジック。日ごとの保存回数から、週を列・曜日を行に
 * した 53 列 × 7 行の格子を組む。描くのは `ActivityGraph.astro`。
 *
 * 日付は **Asia/Tokyo の暦日** (`YYYY-MM-DD`) で扱う。サイトは日本語が前提で、
 * 夜中の 0 時をまたいだ保存が日本の利用者の感覚とずれる UTC より合う。
 * 東京は夏時間を持たないので、+9 時間の固定のずれで足りる。
 */

/** 東京の UTC からのずれ (ミリ秒)。 */
export const TOKYO_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 描く週の数。今週を含めて過去 1 年 (GitHub と同じ 53 列)。 */
export const ACTIVITY_WEEKS = 53;

const DAY_MS = 24 * 60 * 60 * 1000;

/** 格子のひとマス。今日より先のマスは null (描かない)。 */
export interface ActivityCell {
  readonly date: string;
  readonly count: number;
  /** 濃さ。0 は保存なし、1〜4 は多いほど濃い。 */
  readonly level: 0 | 1 | 2 | 3 | 4;
}

/** 月の見出し。その月が始まる列に置く。 */
export interface ActivityMonth {
  readonly column: number;
  /** 1〜12。 */
  readonly month: number;
}

export interface ActivityGrid {
  /** 列 (週) ごとに 7 日分。行 0 が日曜。 */
  readonly weeks: readonly (readonly (ActivityCell | null)[])[];
  readonly months: readonly ActivityMonth[];
  /** 格子の範囲での保存回数の合計。 */
  readonly total: number;
  /** 格子の最初の日 (日曜)。D1 から引く範囲の下限にもなる。 */
  readonly startDate: string;
}

/** ある時刻が東京で何日か。 */
export function tokyoDate(epochMs: number): string {
  return new Date(epochMs + TOKYO_OFFSET_MS).toISOString().slice(0, 10);
}

/** 東京のその日の 0 時を UTC のミリ秒で。 */
export function tokyoDayStartMs(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) - TOKYO_OFFSET_MS;
}

/** 格子の最初の日 (今日から 52 週前の週の日曜)。 */
export function activityStartDate(today: string): string {
  const todayMs = Date.parse(`${today}T00:00:00Z`);
  const weekday = new Date(todayMs).getUTCDay();
  const startMs = todayMs - (weekday + (ACTIVITY_WEEKS - 1) * 7) * DAY_MS;
  return new Date(startMs).toISOString().slice(0, 10);
}

/**
 * 回数を濃さに直す。その人の最多の日を 4 として 4 等分する。
 *
 * 人によって作る量が桁で違うので、決め打ちの閾値ではなく本人の最多に合わせる
 * (少ない人の草が全部薄くならないように)。1 回でもあれば 1 以上にする。
 */
export function activityLevel(
  count: number,
  max: number
): ActivityCell["level"] {
  if (count <= 0 || max <= 0) return 0;
  const level = Math.ceil((count / max) * 4);
  return Math.min(4, Math.max(1, level)) as ActivityCell["level"];
}

/**
 * 日ごとの回数から格子を組む。
 *
 * `counts` に格子の外の日が混じっていても数えない (合計にも最多にも入れない)。
 */
export function buildActivityGrid(
  counts: ReadonlyMap<string, number>,
  today: string
): ActivityGrid {
  const startDate = activityStartDate(today);
  const startMs = Date.parse(`${startDate}T00:00:00Z`);

  const dates: string[] = [];
  for (let i = 0; i < ACTIVITY_WEEKS * 7; i++) {
    dates.push(new Date(startMs + i * DAY_MS).toISOString().slice(0, 10));
  }

  const inRange = dates.filter((date) => date <= today);
  const max = Math.max(0, ...inRange.map((date) => counts.get(date) ?? 0));
  const total = inRange.reduce((sum, date) => sum + (counts.get(date) ?? 0), 0);

  const weeks: (ActivityCell | null)[][] = [];
  const months: ActivityMonth[] = [];
  for (let week = 0; week < ACTIVITY_WEEKS; week++) {
    const days = dates.slice(week * 7, week * 7 + 7);
    weeks.push(
      days.map((date) => {
        if (date > today) return null;
        const count = counts.get(date) ?? 0;
        return { date, count, level: activityLevel(count, max) };
      })
    );

    // 月の見出しは、その週の中に 1 日がある列に置く。最初の列は途中の月でも置く。
    const monthStart = days.find((date) => date.endsWith("-01"));
    if (week === 0) {
      months.push({ column: 0, month: monthOf(monthStart ?? startDate) });
    } else if (monthStart !== undefined && monthStart <= today) {
      months.push({ column: week, month: monthOf(monthStart) });
    }
  }

  // 最初の列の見出しが次の月の見出しと詰まりすぎるなら落とす (GitHub と同じ)。
  const [first, second] = months;
  if (first !== undefined && second !== undefined) {
    if (second.column - first.column < 3) months.shift();
  }

  return { weeks, months, total, startDate };
}

/** `YYYY-MM-DD` の月 (1〜12)。 */
function monthOf(date: string): number {
  return Number(date.slice(5, 7));
}
