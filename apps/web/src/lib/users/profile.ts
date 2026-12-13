/**
 * ユーザーページのサイドバーと活動 (作品年表) の読み取り (D1)。
 *
 * **数えるのは公開作品だけ**。限定公開・未保存・削除済みの作品は一覧に出さないので、
 * 件数・タグ・年表でもその存在を漏らさない (一覧から外したものを数で見せては
 * 同じことになる)。条件は一覧と同じ断片 (`sketches/listed.ts`) を使う。
 */

import { LISTED_SKETCH, OWN_UNLISTED_SKETCH } from "../sketches/listed";
import type { SketchWithOwner } from "../sketches/sketch";
import {
  SKETCH_COLUMNS,
  type SketchWithOwnerRow,
  toSketchWithOwner,
} from "../sketches/store";

import type { TimelineEntry } from "./activity";

/** 公開作品の数。 */
export async function countPublicSketchesByOwner(
  db: D1Database,
  ownerId: number
): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM sketches s
        WHERE s.owner_id = ? AND ${LISTED_SKETCH}`
    )
    .bind(ownerId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/**
 * 本人の限定公開の作品の数 (#426)。上の「公開作品だけを数える」の例外で、
 * **本人にだけ返す `/@<login>/unlisted` のタブにしか出さない**。
 */
export async function countUnlistedSketchesByOwner(
  db: D1Database,
  ownerId: number
): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM sketches s
        WHERE s.owner_id = ? AND ${OWN_UNLISTED_SKETCH}`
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
        WHERE s.owner_id = ? AND ${LISTED_SKETCH}
        GROUP BY t.tag
        ORDER BY n DESC, t.tag ASC
        LIMIT ?`
    )
    .bind(ownerId, limit)
    .all<{ tag: string; n: number }>();
  return results.map((row) => ({ tag: row.tag, count: row.n }));
}

/**
 * `sinceMs` 以降に版を保存した公開作品と、その保存時刻 (作品年表 — #322 / #388)。
 *
 * 年表は作品を「最初に保存した月」(新作) と「その後に版を保存した月」(手を入れた作品)
 * の両方に置くので、範囲より前に作って範囲内で直した作品も含める。新作かどうかの
 * 振り分けは `firstSavedAt` を見て `activity.ts` がする — ここで範囲の下限を
 * `MIN(r.created_at)` に掛けると、範囲の前に作った作品の手直しを落としてしまう。
 *
 * 「保存」は `gist_revisions` の行、つまり **p5stage が版のコピーを持った時刻**
 * (ADR 0016)。台帳は作品ごとに最新 N 版と止めた版だけを持つ (ADR 0109 — #700) ので、
 *
 * - 最初の保存は作品を作った時刻 (`sketches.created_at`) と保存の最古の早い方で見る
 *   (古い版を片付けた作品を「新作」に数え直さない)
 * - 片付けた版の月は印 (`gist_save_months` — #748) にその月の最後の保存として残る。台帳の
 *   行と印の行をどちらも「保存」として読むので、古い版を片付けた作品も手を入れた月が欠けない
 *   (`activity.ts` は 1 か月に 1 回までしか数えないので、印が月の 1 行でも足りる)
 *
 * 作品から版へは `sketches.gist_id` を経由する。`savedAt` は範囲内の保存だけを返す
 * (東京の暦への換算は SQL に書かず、`activity.ts` の 1 か所に置く)。
 */
export async function listTimelineSketchesByOwner(
  db: D1Database,
  ownerId: number,
  sinceMs: number
): Promise<TimelineEntry<SketchWithOwner>[]> {
  const { results } = await db
    .prepare(
      `SELECT ${SKETCH_COLUMNS},
              u.login AS owner_login, u.avatar_url AS owner_avatar_url,
              MIN(s.created_at, MIN(r.created_at)) AS first_saved_at,
              GROUP_CONCAT(
                CASE WHEN r.created_at >= ?1 THEN r.created_at END
              ) AS saved_in_range
         FROM sketches s
         JOIN users u ON u.id = s.owner_id
         JOIN (SELECT gist_id, created_at FROM gist_revisions
               UNION ALL
               SELECT gist_id, last_saved_at FROM gist_save_months) r
           ON r.gist_id = s.gist_id
        WHERE s.owner_id = ?2 AND ${LISTED_SKETCH}
        GROUP BY s.id
       HAVING MAX(r.created_at) >= ?1
        ORDER BY first_saved_at DESC, s.id DESC`
    )
    .bind(sinceMs, ownerId)
    .all<
      SketchWithOwnerRow & {
        first_saved_at: number;
        saved_in_range: string | null;
      }
    >();
  return results.map((row) => ({
    firstSavedAt: row.first_saved_at,
    savedAt: (row.saved_in_range ?? "").split(",").filter(Boolean).map(Number),
    work: toSketchWithOwner(row),
  }));
}
