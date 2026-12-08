/**
 * いいねの読み書き (D1 — #201 / ADR 0033 の決定 1)。
 *
 * 押せるかの判断は `reaction.ts` が済ませている前提。ここは行と件数を揃えて書くだけ。
 */

import { type LikedSketch, toLikedPage } from "./liked";
import { LISTED_SKETCH_INCLUDING_FROZEN } from "./listed";
import type { Page, PageCursor } from "./page-cursor";
import {
  SKETCH_COLUMNS,
  type SketchWithOwnerRow,
  toSketchWithOwner,
} from "./store";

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

interface LikedRow extends SketchWithOwnerRow {
  readonly liked_at: number;
}

/**
 * ある人がいいねした作品を、いいねした順の新しい方から引く (ADR 0033 の決定 6)。
 *
 * **引く鍵は `userId` だけで、呼び出し側はセッションの本人の ID を渡す。** 誰が何に
 * いいねしたかは本人の外に出さない決まりなので、URL やクエリから来た ID を
 * ここへ渡す経路を作らない。
 *
 * 選定は公開・書き出し済み・tombstone でない (`LISTED_SKETCH_INCLUDING_FROZEN`)。
 * ほかの一覧と違い、**凍結した作品も出す** (#224) — 本人がいいねを外せるよう一覧から
 * 辿れるようにする (#213)。カードには凍結の目印が付く。
 * **行は残したまま、引くときに絞る** — いいねした後に限定公開へ変わった作品は
 * 一覧から外れ (URL の推測困難性が唯一の防御 — 決定 1)、公開へ戻れば元の位置に戻る。
 * 削除された作品 (tombstone) は外れ、行も削除のときに消える (`deleteSketch`)。
 *
 * 並びは `sketch_reactions_user (user_id, created_at DESC)` に乗る。同じミリ秒の
 * いいねが並びうるので、作品 ID を第 2 の鍵にして全順序にする (`page-cursor.ts` と
 * 同じ理由)。続きを引く条件も同じ 2 つの鍵で書く。
 */
export async function listLikedSketches(
  db: D1Database,
  userId: number,
  limit: number,
  before: PageCursor | null = null
): Promise<Page<LikedSketch>> {
  // カーソルの時刻の欄には、いいねした時刻が入っている (`toLikedPage`)。
  const after =
    before === null
      ? { sql: "", binds: [] }
      : {
          sql: "AND (r.created_at < ? OR (r.created_at = ? AND r.sketch_id < ?))",
          binds: [before.updatedAt, before.updatedAt, before.id],
        };
  const { results } = await db
    .prepare(
      `SELECT ${SKETCH_COLUMNS},
              u.login AS owner_login, u.avatar_url AS owner_avatar_url,
              r.created_at AS liked_at
         FROM sketch_reactions r
         JOIN sketches s ON s.id = r.sketch_id
         JOIN users u ON u.id = s.owner_id
        WHERE r.user_id = ?
          AND r.kind = 'like'
          AND ${LISTED_SKETCH_INCLUDING_FROZEN}
          ${after.sql}
        ORDER BY r.created_at DESC, r.sketch_id DESC
        LIMIT ?`
    )
    .bind(userId, ...after.binds, limit + 1)
    .all<LikedRow>();

  return toLikedPage(
    results.map((row) => ({
      ...toSketchWithOwner(row),
      likedAt: row.liked_at,
    })),
    limit
  );
}
