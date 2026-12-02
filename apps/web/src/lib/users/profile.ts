/**
 * ユーザーページのサイドバーと活動グラフの読み取り (D1)。
 *
 * **数えるのは公開作品だけ**。限定公開・未保存・削除済みの作品は一覧に出さないので、
 * 件数・タグ・保存回数でもその存在を漏らさない (一覧から外したものを数で見せては
 * 同じことになる)。条件は `listPublicSketchesByOwner` (sketches/store.ts) と揃える。
 */

import { TOKYO_OFFSET_MS } from "./activity";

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
 * 公開作品の保存回数を東京の暦日ごとに (`YYYY-MM-DD` → 回数)。
 *
 * 数えるのは `gist_revisions` の行、つまり **p5stage が版の写しを持った回数**
 * (ADR 0016)。作者が GitHub 側で直接編集した分は、再検証で気付いた日の分として数える。
 * 作品から版へは `sketches.gist_id` を経由する — 切り離した旧 Gist の版は数えない。
 */
export async function listDailyActivityByOwner(
  db: D1Database,
  ownerId: number,
  sinceMs: number
): Promise<Map<string, number>> {
  const { results } = await db
    .prepare(
      `SELECT date((r.created_at + ?) / 1000, 'unixepoch') AS day,
              COUNT(*) AS n
         FROM sketches s
         JOIN gist_revisions r ON r.gist_id = s.gist_id
        WHERE s.owner_id = ? AND ${PUBLIC_SKETCH}
          AND r.created_at >= ?
        GROUP BY day`
    )
    .bind(TOKYO_OFFSET_MS, ownerId, sinceMs)
    .all<{ day: string; n: number }>();
  return new Map(results.map((row) => [row.day, row.n]));
}
