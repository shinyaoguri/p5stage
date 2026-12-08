/**
 * ユーザーページの活動 (月ごとの作品年表 — #322 / #388)。
 *
 * D1 にも DOM にも触らない純ロジック。今月で終わる 12 か月を並べ、各月に 2 種類を置く。
 *
 * - **新作**: その月に最初に保存した作品
 * - **手を入れた作品**: 前の月までに最初に保存し、その月にも版を保存した作品
 *
 * 1 作品は 1 か月に 1 回まで数える (保存回数は数えない)。同じ月に作って直した作品は
 * 新作だけ。日ごとの保存回数を描く「草」をやめた理由: スケッチは毎日作るものではないので、
 * 日のマスはほとんど空になり、保存回数は作品の数ではなく編集の手数を測ってしまう。
 * 月の刻みで作品そのものを並べれば、月に 1 作の人も続けて作っている様子が見え、
 * 手を入れた作品を添えれば、前の作品を育てている様子も見える。
 *
 * 日付は **Asia/Tokyo の暦日** (`YYYY-MM-DD`) で扱う。サイトは日本語が前提で、
 * 夜中の 0 時をまたいだ保存が日本の利用者の感覚とずれる UTC より合う。
 * 東京は夏時間を持たないので、+9 時間の固定のずれで足りる。
 */

/** 東京の UTC からのずれ (ミリ秒)。 */
export const TOKYO_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 並べる月の数。今月を含めて過去 1 年。 */
export const TIMELINE_MONTHS = 12;

/** 1 つの月にサムネイルで出す作品の数。超えた分は件数 (`overflow`) だけを示す。 */
export const TIMELINE_VISIBLE_WORKS = 4;

/** 年表に置く作品 1 つ。`work` の中身 (カードなど) はここでは見ない。 */
export interface TimelineEntry<T> {
  /** 最初に保存した時刻 (UTC のミリ秒)。範囲の前でもよい。 */
  readonly firstSavedAt: number;
  /** 範囲内に版を保存した時刻 (UTC のミリ秒)。最初の保存を含んでよく、順は問わない。 */
  readonly savedAt: readonly number[];
  readonly work: T;
}

/** 年表の 1 列 (1 か月)。 */
export interface TimelineMonth<T> {
  readonly year: number;
  /** 1〜12。 */
  readonly month: number;
  /** サムネイルで出す新作。最初の保存が新しい順。 */
  readonly created: readonly T[];
  /**
   * サムネイルで出す、手を入れた作品。その月の最後の保存が新しい順。表示枠は
   * 新作が優先で、残った枠にだけ入る (`created` と合わせて最大 `TIMELINE_VISIBLE_WORKS` 件)。
   */
  readonly revised: readonly T[];
  /** 新作の数 (サムネイルで出しきれなかった分も含む)。 */
  readonly createdCount: number;
  /** 手を入れた作品の数 (同上)。 */
  readonly revisedCount: number;
  /** サムネイルで出しきれなかった作品の数 (種類を問わない)。 */
  readonly overflow: number;
}

export interface ActivityTimeline<T> {
  /** 古い月から順に `TIMELINE_MONTHS` 列。 */
  readonly months: readonly TimelineMonth<T>[];
  /** 年表の範囲で最初に保存した作品の数 (新作)。 */
  readonly total: number;
  /** 年表の範囲で、どこかの月に手を入れた作品として出た作品の数 (重複なし)。 */
  readonly revisedTotal: number;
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
 * 作品を新作として最初に保存した月の列に、手を入れた作品として版を保存した月の列に
 * 振り分ける。
 *
 * 範囲の外 (最初の月より前・今日より後) の保存は数えない。並び順は入力に頼らない。
 */
export function buildActivityTimeline<T>(
  entries: readonly TimelineEntry<T>[],
  today: string
): ActivityTimeline<T> {
  const startDate = timelineStartDate(today);
  const [startYear, startMonth] = yearMonthOf(startDate);
  const inRange = (date: string): boolean => date >= startDate && date <= today;

  interface Placed {
    readonly at: number;
    readonly work: T;
  }
  const created = new Map<string, Placed[]>();
  const revised = new Map<string, Placed[]>();
  const keys: string[] = [];
  for (let i = 0; i < TIMELINE_MONTHS; i++) {
    const key = firstDayOf(startYear, startMonth + i).slice(0, 7);
    keys.push(key);
    created.set(key, []);
    revised.set(key, []);
  }

  let total = 0;
  let revisedTotal = 0;
  for (const entry of entries) {
    const firstDate = tokyoDate(entry.firstSavedAt);
    const firstMonth = firstDate.slice(0, 7);
    if (inRange(firstDate)) {
      created
        .get(firstMonth)
        ?.push({ at: entry.firstSavedAt, work: entry.work });
      total++;
    }

    // 月ごとに最後の保存だけを残す (1 か月に 1 回まで)。作った月は新作だけ。
    const lastSaveByMonth = new Map<string, number>();
    for (const at of entry.savedAt) {
      const date = tokyoDate(at);
      const month = date.slice(0, 7);
      if (!inRange(date) || month <= firstMonth) continue;
      lastSaveByMonth.set(
        month,
        Math.max(lastSaveByMonth.get(month) ?? at, at)
      );
    }
    for (const [month, at] of lastSaveByMonth) {
      revised.get(month)?.push({ at, work: entry.work });
    }
    if (lastSaveByMonth.size > 0) revisedTotal++;
  }

  const newestFirst = (list: readonly Placed[]): T[] =>
    list.toSorted((a, b) => b.at - a.at).map((p) => p.work);

  const months = keys.map((key) => {
    const createdWorks = newestFirst(created.get(key) ?? []);
    const revisedWorks = newestFirst(revised.get(key) ?? []);
    const shownCreated = createdWorks.slice(0, TIMELINE_VISIBLE_WORKS);
    const shownRevised = revisedWorks.slice(
      0,
      TIMELINE_VISIBLE_WORKS - shownCreated.length
    );
    const [year, month] = yearMonthOf(key);
    return {
      year,
      month,
      created: shownCreated,
      revised: shownRevised,
      createdCount: createdWorks.length,
      revisedCount: revisedWorks.length,
      overflow:
        createdWorks.length +
        revisedWorks.length -
        shownCreated.length -
        shownRevised.length,
    };
  });

  return { months, total, revisedTotal };
}

/** `YYYY-MM` または `YYYY-MM-DD` の年と月 (1〜12)。 */
function yearMonthOf(date: string): [number, number] {
  return [Number(date.slice(0, 4)), Number(date.slice(5, 7))];
}

/** その年月の 1 日 (`YYYY-MM-01`)。月が 1〜12 の外なら年を繰り上げ・繰り下げる。 */
function firstDayOf(year: number, month: number): string {
  return new Date(Date.UTC(year, month - 1, 1)).toISOString().slice(0, 10);
}
