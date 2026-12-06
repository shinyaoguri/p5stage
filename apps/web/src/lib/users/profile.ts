/**
 * ユーザーページのサイドバーと活動 (作品年表) の読み取り (D1)。
 *
 * **数えるのは公開作品だけ**。限定公開・未保存・削除済みの作品は一覧に出さないので、
 * 件数・タグ・年表でもその存在を漏らさない (一覧から外したものを数で見せては
 * 同じことになる)。条件は `listPublicSketchesByOwner` (sketches/store.ts) と揃える。
 */

import type { SketchWithOwner } from "../sketches/sketch";
import {
  SKETCH_COLUMNS,
  type SketchWithOwnerRow,
  toSketchWithOwner,
} from "../sketches/store";

import type { TimelineEntry } from "./activity";

/** 一覧に出る作品の条件。`s` は sketches の別名。 */
const PUBLIC_SKETCH = `s.visibility = 'public'
          AND s.current_revision IS NOT NULL
          AND s.gist_deleted_at IS NULL`;

/** 公開作品の数。 */
export async function countPublicSketchesByOwner(
  db: D1Database,
  ownerId: number
): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM sketches s
        WHERE s.owner_id = ? AND ${PUBLIC_SKETCH}`
    )
    .bind(ownerId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export interface TagCount {
  readonly tag: string;
  readonly count: number;
}

/** 公開作品に付いたタグを、使った作品の多い順に。同数はタグの字順。 */
export async function listTopTagsByOwner(
  db: D1Database,
  ownerId: number,
  limit: number
): Promise<TagCount[]> {
  const { results } = await db
    .prepare(
      `SELECT t.tag AS tag, COUNT(*) AS n
         FROM sketch_tags t
         JOIN sketches s ON s.id = t.sketch_id
        WHERE s.owner_id = ? AND ${PUBLIC_SKETCH}
        GROUP BY t.tag
        ORDER BY n DESC, t.tag ASC
        LIMIT ?`
    )
    .bind(ownerId, limit)
    .all<{ tag: string; n: number }>();
  return results.map((row) => ({ tag: row.tag, count: row.n }));
}

/**
 * `sinceMs` 以降に最初に保存した公開作品を、最初の保存が新しい順に (作品年表 — #322)。
 *
 * 「最初の保存」は `gist_revisions` の最も古い行、つまり **p5stage が最初に版の写しを
 * 持った時刻** (ADR 0016)。作品から版へは `sketches.gist_id` を経由するので、切り離して
 * 別の Gist で保存し直した作品は、新しい Gist の最初の版を最初の保存と数える。
 *
 * 範囲の下限は `HAVING` で最初の保存に掛ける。`WHERE r.created_at >= ?` にすると、
 * 前からある作品の最近の版だけを拾って「最近作った」ことにしてしまう。
 */
export async function listFirstSavedSketchesByOwner(
  db: D1Database,
  ownerId: number,
  sinceMs: number
): Promise<TimelineEntry<SketchWithOwner>[]> {
  const { results } = await db
    .prepare(
      `SELECT ${SKETCH_COLUMNS},
              u.login AS owner_login, u.avatar_url AS owner_avatar_url,
              MIN(r.created_at) AS first_saved_at
         FROM sketches s
         JOIN users u ON u.id = s.owner_id
         JOIN gist_revisions r ON r.gist_id = s.gist_id
        WHERE s.owner_id = ? AND ${PUBLIC_SKETCH}
        GROUP BY s.id
       HAVING first_saved_at >= ?
        ORDER BY first_saved_at DESC, s.id DESC`
    )
    .bind(ownerId, sinceMs)
    .all<SketchWithOwnerRow & { first_saved_at: number }>();
  return results.map((row) => ({
    firstSavedAt: row.first_saved_at,
    work: toSketchWithOwner(row),
  }));
}
