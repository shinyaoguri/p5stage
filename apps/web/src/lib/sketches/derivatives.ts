/**
 * 作品をまたいで、派生が続いている作品を引く (#454 / ADR 0146)。
 *
 * 1 作品の派生の一覧は `store.ts` の `listPublicDerivatives`。こちらはサイト全体から
 * 「いろいろな人に派生されている作品」を選び、その新しい派生を引く 2 つの問い合わせで、
 * トップの棚 (`lib/home/derivative-shelf.ts`) だけが使う。
 *
 * **数えるのは派生の件数ではなく、派生した作者の数。** 1 人が派生を連投しても上がらない。
 * 数は並べ方と足切りにだけ使い、返さない (作品同士の比較として見せない — ADR 0033 決定 6)。
 *
 * 単体テスト: `test/derivative-shelf.test.ts`。
 */

import { listedSketch } from "./listed";
import type { SketchWithOwner } from "./sketch";
import {
  SKETCH_COLUMNS,
  toSketchWithOwner,
  type SketchWithOwnerRow,
} from "./store";

/**
 * 数える派生 (`d`) とその元の作品 (`o`) の組 (`FROM` の中身と `WHERE`)。値は `since` を
 * 2 回渡す。`listed` は派生の側の一覧の条件 (`listedSketch("d")`。引きたい索引に合わせて
 * 呼ぶ側が形を選ぶ)。
 *
 * - `since` 以降に**作られた**派生だけ。`updated_at` の条件は結果を変えない (作品は作った時刻より
 *   前に更新されない) が、並びの索引の範囲になり、期間の外の行を読まずに済む
 * - 元の作品の作者自身による派生は除く
 * - 派生も元の作品も、一覧に載るものだけ。雛形のまま・派生元のままの派生 (ADR 0084) と
 *   運営が外した作品 (ADR 0085) はここで外れる
 */
function countedDerivatives(listed: string): string {
  return `sketches d
           JOIN sketches o ON o.id = d.forked_from_sketch_id
          WHERE d.created_at >= ?
            AND d.updated_at >= ?
            AND d.owner_id <> o.owner_id
            AND ${listed}
            AND ${listedSketch("o")}`;
}

/**
 * `since` 以降に `minAuthors` 人以上から派生された作品を、派生した作者の多い順に引く。
 *
 * 同数なら最後に派生されたのが新しい順、それも同じなら ID の大きい順で、並びを毎回同じにする。
 * **同じ作者の作品は、並びの先頭の 1 つだけ** (1 人の作品で棚を埋めない — ADR 0068 と同じ考え方)。
 *
 * 読み方 (`EXPLAIN QUERY PLAN` で確かめた): 期間の中で更新された公開作品を `sketches_public` の
 * 範囲で読み、元の作品は主キーで引く。集計なので件数では止まらない — 呼ぶ側が結果を共有する。
 */
export async function listDerivedOriginals(
  db: D1Database,
  since: number,
  minAuthors: number,
  limit: number
): Promise<SketchWithOwner[]> {
  const { results } = await db
    .prepare(
      `WITH derived AS (
         SELECT o.id AS id, o.owner_id AS owner_id,
                COUNT(DISTINCT d.owner_id) AS authors,
                MAX(d.created_at) AS derived_at
           FROM ${countedDerivatives(listedSketch("d"))}
          GROUP BY o.id
         HAVING COUNT(DISTINCT d.owner_id) >= ?
       ), ranked AS (
         SELECT id, authors, derived_at,
                ROW_NUMBER() OVER (
                  PARTITION BY owner_id
                  ORDER BY authors DESC, derived_at DESC, id DESC
                ) AS place
           FROM derived
       )
       SELECT ${SKETCH_COLUMNS},
              u.login AS owner_login, u.avatar_url AS owner_avatar_url
         FROM ranked r
         JOIN sketches s ON s.id = r.id
         JOIN users u ON u.id = s.owner_id
        WHERE r.place = 1
        ORDER BY r.authors DESC, r.derived_at DESC, r.id DESC
        LIMIT ?`
    )
    .bind(since, since, minAuthors, limit)
    .all<SketchWithOwnerRow>();

  return results.map(toSketchWithOwner);
}

/**
 * 渡した作品それぞれの、`since` 以降の派生を新しく作られた順に `perOriginal` 件まで引く。
 *
 * 数えるときと同じ条件で選び、**同じ人の派生は最新の 1 つだけ**にする。元の作品ごとに
 * 問い合わせず、1 回で引く (どの作品の派生かは `forkedFromSketchId` が持つ)。
 *
 * `visibility` に単項の `+` を付けて、元の作品の側の索引 `sketches_forked_from` で引かせる
 * (`LISTED_SKETCH_WITHOUT_VISIBILITY_INDEX` と同じ理由)。
 */
export async function listNewestDerivatives(
  db: D1Database,
  originalIds: readonly string[],
  since: number,
  perOriginal: number
): Promise<SketchWithOwner[]> {
  if (originalIds.length === 0) return [];
  const { results } = await db
    .prepare(
      `WITH by_author AS (
         SELECT d.id AS id, d.forked_from_sketch_id AS original_id,
                d.created_at AS created_at,
                ROW_NUMBER() OVER (
                  PARTITION BY d.forked_from_sketch_id, d.owner_id
                  ORDER BY d.created_at DESC, d.id DESC
                ) AS place
           FROM ${countedDerivatives(`+${listedSketch("d")}`)}
            AND d.forked_from_sketch_id IN (${originalIds.map(() => "?").join(", ")})
       ), ranked AS (
         SELECT id, original_id,
                ROW_NUMBER() OVER (
                  PARTITION BY original_id
                  ORDER BY created_at DESC, id DESC
                ) AS place
           FROM by_author
          WHERE place = 1
       )
       SELECT ${SKETCH_COLUMNS},
              u.login AS owner_login, u.avatar_url AS owner_avatar_url
         FROM ranked r
         JOIN sketches s ON s.id = r.id
         JOIN users u ON u.id = s.owner_id
        WHERE r.place <= ?
        ORDER BY r.original_id, r.place`
    )
    .bind(since, since, ...originalIds, perOriginal)
    .all<SketchWithOwnerRow>();

  return results.map(toSketchWithOwner);
}
