/**
 * 管理画面の集計 (D1 — #166 / ADR 0025)。
 *
 * 読むのは既存の台帳だけで、集計のための列や索引は足さない。どれも表の全走査に
 * 近いが、走るのは管理者が開いたときと日次の Cron だけなので、そのままにする。
 *
 * 「アクティブ」の材料は**版のコピーが増えた時刻** (`gist_revisions.created_at`)。
 * ログインの時刻はセッション行がログアウトで消えるので使えない (ADR 0025 の 3)。
 */

import { daysAgo, jstDayKey } from "./time";

/** 今の値。タイルと日次スナップショットの両方がここから作る。 */
export interface Overview {
  readonly users: number;
  readonly newUsers7d: number;
  readonly newUsers30d: number;
  readonly activeAuthors7d: number;
  readonly activeAuthors30d: number;
  readonly sketches: number;
  readonly publicSketches: number;
  readonly unlistedSketches: number;
  readonly revisions: number;
  readonly blobs: number;
  readonly blobBytes: number;
  readonly orphanBytes: number;
}

interface CountRow {
  readonly n: number;
}

/** 1 行 1 列の数を引く文を組む。値が無ければ 0 として読む。 */
function count(db: D1Database, sql: string, ...binds: unknown[]) {
  return db.prepare(`SELECT COALESCE((${sql}), 0) AS n`).bind(...binds);
}

/**
 * 今の値を 1 回のラウンドトリップで引く (`batch`)。
 *
 * 作品は**器だけの行も数える** (`gist_id` が NULL)。管理者が知りたいのは
 * 「どれだけ作られたか」で、書き出しの済み具合ではないため。
 */
export async function readOverview(
  db: D1Database,
  now: number
): Promise<Overview> {
  const since7 = daysAgo(now, 7);
  const since30 = daysAgo(now, 30);
  const activeAuthors = `SELECT COUNT(DISTINCT s.owner_id)
                           FROM gist_revisions r
                           JOIN sketches s ON s.gist_id = r.gist_id
                          WHERE r.created_at >= ?`;

  const results = await db.batch<CountRow>([
    count(db, `SELECT COUNT(*) FROM users`),
    count(db, `SELECT COUNT(*) FROM users WHERE created_at >= ?`, since7),
    count(db, `SELECT COUNT(*) FROM users WHERE created_at >= ?`, since30),
    count(db, activeAuthors, since7),
    count(db, activeAuthors, since30),
    count(db, `SELECT COUNT(*) FROM sketches`),
    count(db, `SELECT COUNT(*) FROM sketches WHERE visibility = 'public'`),
    count(db, `SELECT COUNT(*) FROM sketches WHERE visibility = 'unlisted'`),
    count(db, `SELECT COUNT(*) FROM gist_revisions`),
    count(db, `SELECT COUNT(*) FROM blobs`),
    count(db, `SELECT SUM(size) FROM blobs`),
    count(db, `SELECT SUM(size) FROM blobs WHERE orphaned_at IS NOT NULL`),
  ]);
  const [
    users,
    newUsers7d,
    newUsers30d,
    activeAuthors7d,
    activeAuthors30d,
    sketches,
    publicSketches,
    unlistedSketches,
    revisions,
    blobs,
    blobBytes,
    orphanBytes,
  ] = results.map((result) => result.results[0]?.n ?? 0);

  return {
    users: users!,
    newUsers7d: newUsers7d!,
    newUsers30d: newUsers30d!,
    activeAuthors7d: activeAuthors7d!,
    activeAuthors30d: activeAuthors30d!,
    sketches: sketches!,
    publicSketches: publicSketches!,
    unlistedSketches: unlistedSketches!,
    revisions: revisions!,
    blobs: blobs!,
    blobBytes: blobBytes!,
    orphanBytes: orphanBytes!,
  };
}

/**
 * 直近の保存の時刻。曜日 × 時の表に数える材料 (`countByWeekHour`)。
 *
 * 上限を置くのは、1 回の表示で持ってくる行を有限にするため。超えた分は
 * 古い方から落ちる (表は「直近の傾向」を見るもので、総数はタイルが出す)。
 */
export const REVISION_TIMES_LIMIT = 50_000;

export async function recentRevisionTimes(
  db: D1Database,
  since: number
): Promise<number[]> {
  const { results } = await db
    .prepare(
      `SELECT created_at AS t FROM gist_revisions
        WHERE created_at >= ?
        ORDER BY created_at DESC
        LIMIT ?`
    )
    .bind(since, REVISION_TIMES_LIMIT)
    .all<{ readonly t: number }>();
  return results.map((row) => row.t);
}

/** ユーザー別の容量。 */
export interface StorageByUser {
  readonly id: number;
  readonly login: string;
  readonly bytes: number;
  readonly quotaBytes: number;
  readonly blobs: number;
}

/**
 * 所有で数えた容量の多い順 (ADR 0003 — 同じ blob を 2 人が持てば 2 人とも満額)。
 *
 * 1 人分の合計はクォータ検査 (`assetUsage`) と同じ式。こちらは全員分を並べる
 * ので GROUP BY で引く。
 */
export async function topStorageUsers(
  db: D1Database,
  limit: number
): Promise<StorageByUser[]> {
  const { results } = await db
    .prepare(
      `SELECT u.id, u.login, u.asset_quota_bytes AS quota_bytes,
              SUM(b.size) AS bytes, COUNT(*) AS blobs
         FROM user_blobs ub
         JOIN blobs b ON b.sha256 = ub.sha256
         JOIN users u ON u.id = ub.user_id
        GROUP BY u.id
        ORDER BY bytes DESC, u.id
        LIMIT ?`
    )
    .bind(limit)
    .all<{
      readonly id: number;
      readonly login: string;
      readonly quota_bytes: number;
      readonly bytes: number;
      readonly blobs: number;
    }>();

  return results.map((row) => ({
    id: row.id,
    login: row.login,
    bytes: row.bytes,
    quotaBytes: row.quota_bytes,
    blobs: row.blobs,
  }));
}

/** 日次スナップショットの 1 行。 */
export interface DailyStats {
  readonly day: string;
  readonly users: number;
  readonly activeAuthors7d: number;
  readonly sketches: number;
  readonly revisions: number;
  readonly blobBytes: number;
  readonly orphanBytes: number;
}

/**
 * 今日 (JST) の行を書く。同じ日にもう一度走れば上書きする。
 *
 * Cron (`src/worker.ts`) から呼ぶ。書いた行を返すのは、呼び出し側がログに
 * 残せるようにするため。
 */
export async function recordDailyStats(
  db: D1Database,
  now: number
): Promise<DailyStats> {
  const overview = await readOverview(db, now);
  const stats: DailyStats = {
    day: jstDayKey(now),
    users: overview.users,
    activeAuthors7d: overview.activeAuthors7d,
    sketches: overview.sketches,
    revisions: overview.revisions,
    blobBytes: overview.blobBytes,
    orphanBytes: overview.orphanBytes,
  };

  await db
    .prepare(
      `INSERT INTO daily_stats
         (day, users, active_authors_7d, sketches, revisions,
          blob_bytes, orphan_bytes, recorded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(day) DO UPDATE SET
         users = excluded.users,
         active_authors_7d = excluded.active_authors_7d,
         sketches = excluded.sketches,
         revisions = excluded.revisions,
         blob_bytes = excluded.blob_bytes,
         orphan_bytes = excluded.orphan_bytes,
         recorded_at = excluded.recorded_at`
    )
    .bind(
      stats.day,
      stats.users,
      stats.activeAuthors7d,
      stats.sketches,
      stats.revisions,
      stats.blobBytes,
      stats.orphanBytes,
      now
    )
    .run();

  return stats;
}

/** 新しい日から `limit` 日分。 */
export async function recentDailyStats(
  db: D1Database,
  limit: number
): Promise<DailyStats[]> {
  const { results } = await db
    .prepare(
      `SELECT day, users, active_authors_7d, sketches, revisions,
              blob_bytes, orphan_bytes
         FROM daily_stats
        ORDER BY day DESC
        LIMIT ?`
    )
    .bind(limit)
    .all<{
      readonly day: string;
      readonly users: number;
      readonly active_authors_7d: number;
      readonly sketches: number;
      readonly revisions: number;
      readonly blob_bytes: number;
      readonly orphan_bytes: number;
    }>();

  return results.map((row) => ({
    day: row.day,
    users: row.users,
    activeAuthors7d: row.active_authors_7d,
    sketches: row.sketches,
    revisions: row.revisions,
    blobBytes: row.blob_bytes,
    orphanBytes: row.orphan_bytes,
  }));
}
