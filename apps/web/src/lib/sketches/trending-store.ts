/**
 * 人気順のスコアを D1 に書く (#201 / ADR 0033 の決定 5)。
 *
 * 日次の Cron (`worker.ts`) からだけ呼ぶ。作品を ID の順にページをめくって読み、
 * スコアを計算し (`trending.ts`)、変わった分だけを書く。要求の経路からは呼ばない。
 *
 * **全作品を読む。** 一覧に出なくなった作品 (限定公開へ変えた・凍結した・削除した) の
 * スコアを 0 に戻すため。読むのは作品 1 行あたり数列で、書くのは値が変わった行だけ。
 *
 * 途中で切れても壊れない。どのページも「今の数から計算した値で置き換える」だけなので、
 * 残りは次の起動が計算し直す。
 */

import { planTrendingUpdates, type TrendingRow } from "./trending";

/** 1 回に読む作品の数。書くときも同じ区切りで JSON 1 つにまとめて渡す。 */
const SCAN_PAGE = 500;

interface ScoreRow {
  readonly id: string;
  readonly created_at: number;
  readonly like_count: number;
  readonly view_count: number;
  readonly trending_score: number;
  readonly listed: number;
}

/**
 * 1 ページを読む。`listed` は一覧の選定条件 (`listPublicSketches` の 3 条件と
 * 墓石でないこと) をそのまま書いたもの。
 */
const SELECT_PAGE = `SELECT id, created_at, like_count, view_count, trending_score,
       (visibility = 'public'
        AND current_revision IS NOT NULL
        AND gist_deleted_at IS NULL
        AND deleted_at IS NULL) AS listed
  FROM sketches
 WHERE id > ?1
 ORDER BY id
 LIMIT ?2`;

/** 変わった分を書く。値は JSON 1 つにまとめる (束縛する値の数の上限に掛からない)。 */
const WRITE_SCORES = `UPDATE sketches
   SET trending_score = j.value ->> 'score'
  FROM json_each(?1) AS j
 WHERE sketches.id = j.value ->> 'id'`;

export interface TrendingReport {
  /** 読んだ作品の数。 */
  readonly scanned: number;
  /** スコアを書き換えた作品の数。 */
  readonly written: number;
}

/** スコアを計算し直して書く (Cron)。 */
export async function refreshTrendingScores(
  db: D1Database,
  now: number
): Promise<TrendingReport> {
  let scanned = 0;
  let written = 0;
  let after = "";

  for (;;) {
    const { results } = await db
      .prepare(SELECT_PAGE)
      .bind(after, SCAN_PAGE)
      .all<ScoreRow>();
    const last = results[results.length - 1];
    if (last === undefined) break;

    scanned += results.length;
    const updates = planTrendingUpdates(results.map(toTrendingRow), now);
    if (updates.length > 0) {
      const result = await db
        .prepare(WRITE_SCORES)
        .bind(JSON.stringify(updates))
        .run();
      written += result.meta.changes;
    }

    if (results.length < SCAN_PAGE) break;
    after = last.id;
  }

  return { scanned, written };
}

function toTrendingRow(row: ScoreRow): TrendingRow {
  return {
    id: row.id,
    createdAt: row.created_at,
    likes: row.like_count,
    views: row.view_count,
    score: row.trending_score,
    listed: row.listed === 1,
  };
}
