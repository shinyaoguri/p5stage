/**
 * いいねの読み書き (D1 — #201 / ADR 0033 の決定 1)。
 *
 * 押せるかの判断は `reaction.ts` が済ませている前提。ここは行と件数を揃えて書くだけ。
 */

/** ある人から見た、作品のいいねの状態。 */
export interface LikeState {
  readonly liked: boolean;
  readonly count: number;
}

/** 件数を行から数え直して書き戻す文。差分で足し引きしないので、競合してもずれない。 */
const RECOUNT = `UPDATE sketches
    SET like_count = (SELECT COUNT(*) FROM sketch_reactions
                       WHERE sketch_id = ? AND kind = 'like')
  WHERE id = ?`;

const STATE = `SELECT s.like_count AS count,
       EXISTS (SELECT 1 FROM sketch_reactions r
                WHERE r.sketch_id = s.id AND r.user_id = ? AND r.kind = 'like') AS liked
  FROM sketches s
 WHERE s.id = ?`;

interface StateRow {
  readonly count: number;
  readonly liked: number;
}

function toState(row: StateRow | null | undefined): LikeState {
  return { liked: row?.liked === 1, count: row?.count ?? 0 };
}

/**
 * いいねを付ける / 外す。冪等 (二度押しても、無いものを外しても成功)。
 *
 * 行の追加 (削除)・件数の数え直し・状態の読み直しを 1 batch (トランザクション) で書く。
 */
export async function setLike(
  db: D1Database,
  sketchId: string,
  userId: number,
  on: boolean,
  now: number
): Promise<LikeState> {
  const change = on
    ? db
        .prepare(
          `INSERT OR IGNORE INTO sketch_reactions (sketch_id, user_id, kind, created_at)
           VALUES (?, ?, 'like', ?)`
        )
        .bind(sketchId, userId, now)
    : db
        .prepare(
          `DELETE FROM sketch_reactions
            WHERE sketch_id = ? AND user_id = ? AND kind = 'like'`
        )
        .bind(sketchId, userId);

  const results = await db.batch([
    change,
    db.prepare(RECOUNT).bind(sketchId, sketchId),
    db.prepare(STATE).bind(userId, sketchId),
  ]);
  return toState(results[2]?.results[0] as StateRow | undefined);
}

/** ある人から見た状態を引く。 */
export async function getLikeState(
  db: D1Database,
  sketchId: string,
  userId: number
): Promise<LikeState> {
  const row = await db.prepare(STATE).bind(userId, sketchId).first<StateRow>();
  return toState(row);
}
