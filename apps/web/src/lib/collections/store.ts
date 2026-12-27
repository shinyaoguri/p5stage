/**
 * 利用者が持つコレクションの読み書き (#1526 / ADR 1526)。
 *
 * 見せてよい作品は、置いた時ではなく見る時に決める ({@link VISIBLE_ITEM})。置いた後に作者が
 * 限定公開へ戻した・消した作品は、行を残したまま出さない。
 */

import {
  CREATION_COUNTS,
  CREATION_LIMITS,
  CreationLimitError,
} from "../limits/creation";
import type { SketchWithOwner } from "../sketches/sketch";
import {
  SKETCH_COLUMNS,
  toSketchWithOwner,
  type SketchWithOwnerRow,
} from "../sketches/store";
import { generateStudioId } from "../studios/id";

import {
  COLLECTION_ITEMS_MAX,
  type UserCollection,
  type UserCollectionChanges,
} from "./collection";

const COLUMNS = `c.id, c.owner_id AS ownerId, u.login AS ownerLogin, c.title, c.description,
        c.visibility, c.moderation_hold AS moderationHold, c.created_at AS createdAt,
        c.updated_at AS updatedAt`;

/** プロフィールの一覧で誰にでも出すもの。仮に外している間も、ページは URL から開ける (#1540)。 */
const LISTED = "c.visibility = 'public' AND c.moderation_hold IS NULL";

/**
 * コレクション `c` の中で、見る人に出してよい作品 `s`。`?` は見る人の ID (未ログインは null)。
 *
 * - 自分の作品は、保存してあれば出す
 * - 他人の作品は、公開で中身を出せるものだけ
 * - 限定公開のコレクションでは、持ち主自身の限定公開の作品も出す。公開のコレクションに置いた
 *   ものは、一覧からたどれてしまうので持ち主にしか出さない
 */
const VISIBLE_ITEM = `s.deleted_at IS NULL AND s.current_revision IS NOT NULL
          AND (s.owner_id = ? OR (
            s.gist_deleted_at IS NULL AND s.moderation_hold IS NULL
            AND (s.published_revision IS NOT NULL OR s.live_since IS NOT NULL)
            AND (s.visibility = 'public'
                 OR (c.visibility = 'unlisted' AND s.owner_id = c.owner_id))))`;

export async function createUserCollection(
  db: D1Database,
  ownerId: number,
  title: string,
  now: number
): Promise<string> {
  const id = generateStudioId();
  const { meta } = await db
    .prepare(
      `INSERT INTO user_collections (id, owner_id, title, created_at, updated_at)
       SELECT ?, ?, ?, ?, ? WHERE ${CREATION_COUNTS.userCollection} < ?`
    )
    .bind(id, ownerId, title, now, now, ownerId, CREATION_LIMITS.userCollection)
    .run();
  if (meta.changes === 0) throw new CreationLimitError("userCollection");
  return id;
}

/** 見る人が開けるコレクション。運営が非表示にしたものは、持ち主のほかには「無い」。 */
export function getUserCollection(
  db: D1Database,
  id: string,
  viewerId: number | null
): Promise<UserCollection | null> {
  return db
    .prepare(
      `SELECT ${COLUMNS} FROM user_collections c JOIN users u ON u.id = c.owner_id
        WHERE c.id = ? AND (c.moderation_hold IS NOT 'hidden' OR c.owner_id = ?)`
    )
    .bind(id, viewerId)
    .first<UserCollection>();
}

/** コレクションの作品を、置いた順に。見る人に出せないものは除く。 */
export async function listCollectionSketches(
  db: D1Database,
  id: string,
  viewerId: number | null
): Promise<SketchWithOwner[]> {
  const { results } = await db
    .prepare(
      `SELECT ${SKETCH_COLUMNS}, u.login AS owner_login, u.avatar_url AS owner_avatar_url
         FROM user_collection_items i
         JOIN user_collections c ON c.id = i.collection_id
         JOIN sketches s ON s.id = i.sketch_id
         JOIN users u ON u.id = s.owner_id
        WHERE i.collection_id = ? AND ${VISIBLE_ITEM}
        ORDER BY i.position, i.added_at, s.id`
    )
    .bind(id, viewerId)
    .all<SketchWithOwnerRow>();
  return results.map(toSketchWithOwner);
}

export interface UserCollectionSummary {
  readonly collection: UserCollection;
  readonly count: number;
  /** 一覧の縮小画に使う、先頭の作品。 */
  readonly first: readonly SketchWithOwner[];
}

/** その人のコレクション。限定公開と、運営が外しているものは、本人にだけ返す。 */
export async function listUserCollections(
  db: D1Database,
  ownerId: number,
  viewerId: number | null,
  previews: number
): Promise<UserCollectionSummary[]> {
  const { results: collections } = await db
    .prepare(
      `SELECT ${COLUMNS} FROM user_collections c JOIN users u ON u.id = c.owner_id
        WHERE c.owner_id = ? AND ((${LISTED}) OR c.owner_id = ?)
        ORDER BY c.updated_at DESC, c.id LIMIT ?`
    )
    .bind(ownerId, viewerId, CREATION_LIMITS.userCollection)
    .all<UserCollection>();
  if (collections.length === 0) return [];

  const { results: rows } = await db
    .prepare(
      `SELECT * FROM (
         SELECT ${SKETCH_COLUMNS}, ou.login AS owner_login, ou.avatar_url AS owner_avatar_url,
                c.id AS collection_id,
                COUNT(*) OVER (PARTITION BY c.id) AS total,
                ROW_NUMBER() OVER (PARTITION BY c.id ORDER BY i.position, i.added_at, s.id) AS rank
           FROM user_collections c
           JOIN user_collection_items i ON i.collection_id = c.id
           JOIN sketches s ON s.id = i.sketch_id
           JOIN users ou ON ou.id = s.owner_id
          WHERE c.owner_id = ? AND ((${LISTED}) OR c.owner_id = ?)
            AND ${VISIBLE_ITEM})
        WHERE rank <= ? ORDER BY collection_id, rank`
    )
    .bind(ownerId, viewerId, viewerId, previews)
    .all<
      SketchWithOwnerRow & {
        readonly collection_id: string;
        readonly total: number;
      }
    >();
  const byCollection = Map.groupBy(rows, (row) => row.collection_id);
  return collections.map((collection) => {
    const own = byCollection.get(collection.id) ?? [];
    return {
      collection,
      count: own[0]?.total ?? 0,
      first: own.map(toSketchWithOwner),
    };
  });
}

/** プロフィールのタブに出す数。公開のものだけを数える。 */
export async function countPublicCollections(
  db: D1Database,
  ownerId: number
): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM user_collections c WHERE c.owner_id = ? AND ${LISTED}`
    )
    .bind(ownerId)
    .first<{ readonly n: number }>();
  return row?.n ?? 0;
}

/** 書き換える。持ち主でなければ false。 */
export async function updateUserCollection(
  db: D1Database,
  id: string,
  ownerId: number,
  changes: UserCollectionChanges,
  now: number
): Promise<boolean> {
  const owned = "SELECT 1 FROM user_collections WHERE id = ? AND owner_id = ?";
  const results = await db.batch([
    db
      .prepare(
        `UPDATE user_collections
            SET title = COALESCE(?, title), description = COALESCE(?, description),
                visibility = COALESCE(?, visibility), updated_at = ?
          WHERE id = ? AND owner_id = ?`
      )
      .bind(
        changes.title ?? null,
        changes.description ?? null,
        changes.visibility ?? null,
        now,
        id,
        ownerId
      ),
    ...(changes.remove === undefined || changes.remove.length === 0
      ? []
      : [
          db
            .prepare(
              `DELETE FROM user_collection_items WHERE collection_id = ?
                  AND sketch_id IN (SELECT value FROM json_each(?)) AND EXISTS (${owned})`
            )
            .bind(id, JSON.stringify(changes.remove), id, ownerId),
        ]),
    ...(changes.order === undefined
      ? []
      : [
          // 送られた順を先頭から。無い作品は、元の順のまま後ろに続ける。
          db
            .prepare(
              `UPDATE user_collection_items SET position = COALESCE(
                 (SELECT key FROM json_each(?) WHERE value = sketch_id),
                 position + ${COLLECTION_ITEMS_MAX})
                WHERE collection_id = ? AND EXISTS (${owned})`
            )
            .bind(JSON.stringify(changes.order), id, id, ownerId),
        ]),
  ]);
  return (results[0]?.meta.changes ?? 0) > 0;
}

/** 消す。未処理の通報は同時に片付ける。持ち主でなければ false。 */
export async function deleteUserCollection(
  db: D1Database,
  id: string,
  ownerId: number,
  now: number
): Promise<boolean> {
  const [deleted] = await db.batch([
    db
      .prepare("DELETE FROM user_collections WHERE id = ? AND owner_id = ?")
      .bind(id, ownerId),
    db
      .prepare(
        `UPDATE reports SET resolved_at = ?
          WHERE target_type = 'collection' AND target_id = ? AND resolved_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM user_collections WHERE id = ?)`
      )
      .bind(now, id, id),
  ]);
  return (deleted?.meta.changes ?? 0) > 0;
}

export type AddResult =
  | "added"
  | "not_found"
  /** 他人の限定公開・未保存など、置けない作品が混じっている。 */
  | "not_addable"
  | "full";

/** 作品を末尾に足す。1 つでも置けないものがあれば、どれも足さない。 */
export async function addCollectionSketches(
  db: D1Database,
  id: string,
  ownerId: number,
  sketchIds: readonly string[],
  now: number
): Promise<AddResult> {
  const chosen = JSON.stringify(sketchIds);
  const state = await db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM sketches s WHERE s.id IN (SELECT value FROM json_each(?))
                AND ${VISIBLE_ITEM}) AS addable,
              (SELECT COUNT(*) FROM user_collection_items WHERE collection_id = c.id) AS held,
              (SELECT COUNT(*) FROM user_collection_items WHERE collection_id = c.id
                AND sketch_id IN (SELECT value FROM json_each(?))) AS already
         FROM user_collections c WHERE c.id = ? AND c.owner_id = ?`
    )
    .bind(chosen, ownerId, chosen, id, ownerId)
    .first<{
      readonly addable: number;
      readonly held: number;
      readonly already: number;
    }>();
  if (state === null) return "not_found";
  if (state.addable < sketchIds.length) return "not_addable";
  if (state.held - state.already + sketchIds.length > COLLECTION_ITEMS_MAX) {
    return "full";
  }
  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO user_collection_items
           (collection_id, sketch_id, position, added_at, added_revision)
         SELECT ?, s.id, chosen.key + 1 + (SELECT COALESCE(MAX(position), -1)
                                             FROM user_collection_items WHERE collection_id = ?),
                ?, COALESCE(s.published_revision, s.current_revision)
           FROM json_each(?) chosen JOIN sketches s ON s.id = chosen.value
          WHERE s.current_revision IS NOT NULL`
      )
      .bind(id, id, now, chosen),
    db
      .prepare(
        "UPDATE user_collections SET updated_at = ? WHERE id = ? AND owner_id = ?"
      )
      .bind(now, id, ownerId),
  ]);
  return "added";
}
