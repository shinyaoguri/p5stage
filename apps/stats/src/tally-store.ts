/**
 * 区分ごとの累計の持ち方 (#824 / ADR 0126 決定 6)。
 *
 * 受け口は 1 件ごとに D1 へ書かない (ADR 0025 決定 3 と同じ理由)。月ごとの Durable Object
 * (`StatsTally`) が SQLite に累計を持って加算し、アラームで**累計そのもの**を D1 へ上書きする。
 *
 * - 上書きなので、同じ累計を何度書いても二重に数えない (アラームの再実行に耐える)
 * - 小さい累計では上書きしない。古い書き出しが後から届いても、新しい値を巻き戻さない
 *
 * DO にも D1 にも依らない文と関数だけをここに置き、単体テストから SQLite で確かめる。
 */

import type { StatsBucket } from "./classify";
import { retentionCutoff } from "./report";

/** DO の SQLite に置く表。月は DO ごとに分かれるので列に持たない。 */
export const TALLY_SCHEMA = `CREATE TABLE IF NOT EXISTS tally (
  metric_version INTEGER NOT NULL,
  metric TEXT NOT NULL,
  dimension TEXT NOT NULL,
  bucket TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (metric_version, metric, dimension, bucket)
) STRICT`;

/** 1 つの区分に +1 する。 */
export const TALLY_INCREMENT = `INSERT INTO tally (metric_version, metric, dimension, bucket, count)
VALUES (?, ?, ?, ?, 1)
ON CONFLICT (metric_version, metric, dimension, bucket) DO UPDATE SET count = count + 1`;

/** 書き出す累計を読む。 */
export const TALLY_SELECT = `SELECT metric_version, metric, dimension, bucket, count FROM tally`;

/** 1 つの区分の累計。 */
export interface TallyRow {
  readonly metric_version: number;
  readonly metric: string;
  readonly dimension: string;
  readonly bucket: string;
  readonly count: number;
}

/** `TALLY_INCREMENT` に渡す値の並び。 */
export function incrementArgs(
  bucket: StatsBucket
): [number, string, string, string] {
  return [bucket.version, bucket.metric, bucket.dimension, bucket.bucket];
}

/**
 * D1 へ累計を上書きする文。累計の列は JSON 1 つで渡し、何区分あっても 1 文で済ませる
 * (区分は国の数だけ増えうる。D1 の 1 起動あたりの文の数を使い切らないように)。
 * `WHERE true` は、`INSERT … SELECT` と `ON CONFLICT` の構文の曖昧さを解くための SQLite の決まり。
 */
export const FLUSH_SQL = `INSERT INTO stats_counts (month_jst, metric_version, metric, dimension, bucket, count, updated_at)
SELECT ?1, value ->> 'metric_version', value ->> 'metric', value ->> 'dimension', value ->> 'bucket', value ->> 'count', ?3
FROM json_each(?2) WHERE true
ON CONFLICT (month_jst, metric_version, metric, dimension, bucket) DO UPDATE SET
  count = excluded.count,
  updated_at = excluded.updated_at
WHERE excluded.count > stats_counts.count`;

/** 累計を D1 へ上書きする。累計が空なら何もしない。 */
export async function flushTally(
  db: D1Database,
  month: string,
  rows: readonly TallyRow[],
  now: Date
): Promise<void> {
  if (rows.length === 0) return;
  await db
    .prepare(FLUSH_SQL)
    .bind(month, JSON.stringify(rows), now.toISOString())
    .run();
}

/** 加算の後、書き出しまで待つ時間。最後の加算から遅くともこの間に D1 へ載る。 */
export const FLUSH_DELAY_MS = 10 * 60 * 1000;

/** 保持の期限 (確定から 24 か月) を過ぎた月の行を消す文 (#829 / ADR 0126 決定 7)。 */
export const PURGE_SQL = `DELETE FROM stats_counts WHERE month_jst < ?1`;

/**
 * 保持の期限を過ぎた月の行を D1 から消す。受け口の Worker の Cron が毎日呼ぶので、1 回
 * 失敗しても翌日に消える。消した行は D1 の Time Travel の期間 (30 日) だけ復元できる。
 */
export async function purgeExpired(db: D1Database, now: Date): Promise<void> {
  await db.prepare(PURGE_SQL).bind(retentionCutoff(now)).run();
}
