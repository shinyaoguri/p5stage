/**
 * ユーザーページの活動 (月ごとの作品年表 — #322)。
 *
 * D1 にも DOM にも触らない純ロジック。作品を**最初に保存した月**の列に 1 回だけ置き、
 * 今月で終わる 12 か月を並べる。描くのは `ActivityTimeline.astro`。
 *
 * 日ごとの保存回数を描く「草」をやめた理由: スケッチは毎日作るものではないので、
 * 日のマスはほとんど空になり、保存回数は作品の数ではなく編集の手数を測ってしまう。
 * 月の刻みで作品そのものを並べれば、月に 1 作の人も続けて作っている様子が見える。
 *
 * 日付は **Asia/Tokyo の暦日** (`YYYY-MM-DD`) で扱う。サイトは日本語が前提で、
 * 夜中の 0 時をまたいだ保存が日本の利用者の感覚とずれる UTC より合う。
 * 東京は夏時間を持たないので、+9 時間の固定のずれで足りる。
 */

/** 東京の UTC からのずれ (ミリ秒)。 */
export const TOKYO_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 並べる月の数。今月を含めて過去 1 年。 */
export const TIMELINE_MONTHS = 12;

/** 1 つの月に絵で出す作品の数。超えた分は件数 (`overflow`) だけを示す。 */
export const TIMELINE_VISIBLE_WORKS = 4;

/** 年表に置く作品 1 つ。`work` の中身 (カードなど) はここでは見ない。 */
export interface TimelineEntry<T> {
  /** 最初に保存した時刻 (UTC のミリ秒)。 */
  readonly firstSavedAt: number;
  readonly work: T;
}

/** 年表の 1 列 (1 か月)。 */
export interface TimelineMonth<T> {
  readonly year: number;
  /** 1〜12。 */
  readonly month: number;
  /** 絵で出す作品。最初の保存が新しい順で、最大 `TIMELINE_VISIBLE_WORKS` 件。 */
  readonly works: readonly T[];
  /** 絵に出しきれなかった作品の数。 */
  readonly overflow: number;
}

export interface ActivityTimeline<T> {
  /** 古い月から順に `TIMELINE_MONTHS` 列。 */
  readonly months: readonly TimelineMonth<T>[];
  /** 年表の範囲で最初に保存した作品の数。 */
  readonly total: number;
}

/** ある時刻が東京で何日か。 */
export function tokyoDate(epochMs: number): string {
  return new Date(epochMs + TOKYO_OFFSET_MS).toISOString().slice(0, 10);
}

/** 東京のその日の 0 時を UTC のミリ秒で。 */
export function tokyoDayStartMs(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) - TOKYO_OFFSET_MS;
}

/** 年表の最初の月の 1 日 (今月を含めて 12 か月前)。D1 から引く範囲の下限にもなる。 */
export function timelineStartDate(today: string): string {
  const [year, month] = yearMonthOf(today);
  return firstDayOf(year, month - (TIMELINE_MONTHS - 1));
}

/**
 * 作品を最初に保存した月の列に振り分ける。
 *
 * 範囲の外 (最初の月より前・今日より後) の作品は数えない。並び順は入力に頼らず、
 * 列の中で最初の保存が新しい順にそろえる。
 */
export function buildActivityTimeline<T>(
  entries: readonly TimelineEntry<T>[],
  today: string
): ActivityTimeline<T> {
  const startDate = timelineStartDate(today);
  const [startYear, startMonth] = yearMonthOf(startDate);

  const buckets = new Map<string, TimelineEntry<T>[]>();
  const keys: string[] = [];
  for (let i = 0; i < TIMELINE_MONTHS; i++) {
    const key = firstDayOf(startYear, startMonth + i).slice(0, 7);
    keys.push(key);
    buckets.set(key, []);
  }

  let total = 0;
  for (const entry of entries) {
    const date = tokyoDate(entry.firstSavedAt);
    if (date < startDate || date > today) continue;
    buckets.get(date.slice(0, 7))?.push(entry);
    total++;
  }

  const months = keys.map((key) => {
    const sorted = (buckets.get(key) ?? []).toSorted(
      (a, b) => b.firstSavedAt - a.firstSavedAt
    );
    const [year, month] = yearMonthOf(key);
    return {
      year,
      month,
      works: sorted.slice(0, TIMELINE_VISIBLE_WORKS).map((e) => e.work),
      overflow: Math.max(0, sorted.length - TIMELINE_VISIBLE_WORKS),
    };
  });

  return { months, total };
}

/** `YYYY-MM` または `YYYY-MM-DD` の年と月 (1〜12)。 */
function yearMonthOf(date: string): [number, number] {
  return [Number(date.slice(0, 4)), Number(date.slice(5, 7))];
}

/** その年月の 1 日 (`YYYY-MM-01`)。月が 1〜12 の外なら年を繰り上げ・繰り下げる。 */
function firstDayOf(year: number, month: number): string {
  return new Date(Date.UTC(year, month - 1, 1)).toISOString().slice(0, 10);
}
