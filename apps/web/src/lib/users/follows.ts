/**
 * フォローの読み書き (#1558 / ADR 0444)。
 *
 * 誰をフォローしているかは本人にだけ返す。`followerId` にはセッションの本人だけを渡し、フォロワーの
 * 一覧や数を引く関数は作らない。
 */

import type { PublicUser } from "./store";

/** 1 人がフォローできる数。お知らせを読むたびに引く行の上限になる。 */
export const FOLLOW_LIMIT = 1000;

export async function isFollowing(
  db: D1Database,
  followerId: number,
  followeeId: number
): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?")
    .bind(followerId, followeeId)
    .first();
  return row !== null;
}

/** フォローする (冪等)。上限に達していて足せなければ false。相手が自分でないことは呼ぶ側が見る。 */
export async function follow(
  db: D1Database,
  followerId: number,
  followeeId: number,
  now: number
): Promise<boolean> {
  const { meta } = await db
    .prepare(
      `INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at)
       SELECT ?, ?, ?
        WHERE (SELECT COUNT(*) FROM follows WHERE follower_id = ?) < ?`
    )
    .bind(followerId, followeeId, now, followerId, FOLLOW_LIMIT)
    .run();
  return meta.changes > 0 || (await isFollowing(db, followerId, followeeId));
}

/** フォローをやめる (冪等)。 */
export async function unfollow(
  db: D1Database,
  followerId: number,
  followeeId: number
): Promise<void> {
  await db
    .prepare("DELETE FROM follows WHERE follower_id = ? AND followee_id = ?")
    .bind(followerId, followeeId)
    .run();
}

/** フォロー中の人。新しくフォローした順。 */
export async function listFollowing(
  db: D1Database,
  followerId: number
): Promise<Pick<PublicUser, "login" | "avatarUrl">[]> {
  const { results } = await db
    .prepare(
      `SELECT u.login, u.avatar_url AS avatarUrl
         FROM follows f JOIN users u ON u.id = f.followee_id
        WHERE f.follower_id = ?
        ORDER BY f.created_at DESC, u.id DESC`
    )
    .bind(followerId)
    .all<{ login: string; avatarUrl: string | null }>();
  return results;
}
