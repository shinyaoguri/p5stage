/**
 * 編集の回ごとの静止画 (#447 の段 2 / #1040 / ADR 0156 決定 5) の置き場。
 *
 * 画像は配信用の R2 (`CONTENT`) の `stills/<sketchId>/…`、置いてある 1 枚ごとの行は D1 の
 * `sketch_stills` (migration 0067)。決まり (キー・間引き方) は `stills.ts`。
 *
 * **書く順は R2 → D1。** 表に行がある静止画には必ず画像がある。D1 で落ちたときに残る画像と、
 * 間引いた画像を消し損ねた分は、表から辿れないだけで誰にも出ず、作品を消すときに前置きごと
 * 消える (`purge.ts`)。
 */

import {
  MAX_STILLS_PER_SESSION,
  planStillThinning,
  STILL_MIME,
  stillKey,
  type StillRef,
} from "./stills";

/**
 * 版が台帳に載った時刻。台帳に無ければ null。
 *
 * 静止画を回へ結ぶ物差し (`sketch_stills.revision_at`)。区切り (`seal-sql.ts`) が境を
 * 写すのと同じ列を読む。
 */
export async function findRevisionAt(
  db: D1Database,
  gistId: string,
  revision: string
): Promise<number | null> {
  const row = await db
    .prepare(
      `SELECT created_at FROM gist_revisions WHERE gist_id = ? AND revision = ?`
    )
    .bind(gistId, revision)
    .first<{ created_at: number }>();
  return row?.created_at ?? null;
}

/**
 * 台帳の時刻 `?2` の静止画と同じ回に入る静止画の条件。`?1` が作品。
 *
 * 回に属する版の規則 (ADR 0156 決定 4) と同じく、境は回の表の `sealed_through` — 前の境は
 * `?2` より前の最後の境、この回の境は `?2` 以後の最初の境で、無ければ編集中の回 (上が開いて
 * いる)。区切る版が台帳に無かった回は境が NULL なので数えない。
 */
const SAME_SESSION = `revision_at > COALESCE(
        (SELECT MAX(e.sealed_through) FROM sketch_edit_sessions e
          WHERE e.sketch_id = ?1 AND e.sealed_through < ?2), -1)
    AND revision_at <= COALESCE(
        (SELECT MIN(e.sealed_through) FROM sketch_edit_sessions e
          WHERE e.sketch_id = ?1 AND e.sealed_through >= ?2), ${String(Number.MAX_SAFE_INTEGER)})`;

/**
 * 表に 1 行足し (同じ版の撮り直しなら何もしない)、その回が上限を超えていれば間引く。
 * 表から消した静止画を返す (画像は呼ぶ側が消す)。
 *
 * 間引く文は「回の枚数がまだ上限を超えている」を条件にする。同じ回の静止画が同時に 2 枚
 * 届いて、それぞれが別の 1 枚を選んでも、上限を割って消しすぎない (batch は 1 つの
 * トランザクションで、後の文は前の文の削除を見る)。
 */
export async function recordStill(
  db: D1Database,
  sketchId: string,
  still: StillRef,
  max: number = MAX_STILLS_PER_SESSION
): Promise<StillRef[]> {
  const [, listed] = await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO sketch_stills (sketch_id, revision_at, revision)
         VALUES (?1, ?2, ?3)`
      )
      .bind(sketchId, still.revisionAt, still.revision),
    db
      .prepare(
        `SELECT revision_at, revision FROM sketch_stills
          WHERE sketch_id = ?1 AND ${SAME_SESSION}
          ORDER BY revision_at, revision`
      )
      .bind(sketchId, still.revisionAt),
  ]);
  const session = (
    (listed?.results ?? []) as { revision_at: number; revision: string }[]
  ).map((row) => ({ revisionAt: row.revision_at, revision: row.revision }));
  const planned = planStillThinning(session, max);
  if (planned.length === 0) return [];

  const results = await db.batch(
    planned.map((drop) =>
      db
        .prepare(
          `DELETE FROM sketch_stills
            WHERE sketch_id = ?1 AND revision_at = ?3 AND revision = ?4
              AND (SELECT COUNT(*) FROM sketch_stills
                    WHERE sketch_id = ?1 AND ${SAME_SESSION}) > ?5`
        )
        .bind(sketchId, still.revisionAt, drop.revisionAt, drop.revision, max)
    )
  );
  return planned.filter((_, index) => (results[index]?.meta.changes ?? 0) > 0);
}

/**
 * 静止画を置き、回ごとの上限まで間引く。表から外した静止画を返す (画像も消す)。
 *
 * 間引いた画像を消し損ねても投げない — 表から辿れないので誰にも出ず、作品を消すときに
 * 前置きごと消える。置く前の失敗 (R2・D1) は投げる。
 */
export async function addStill(
  db: D1Database,
  bucket: Pick<R2Bucket, "put" | "delete">,
  sketchId: string,
  still: StillRef,
  bytes: ArrayBuffer | Uint8Array
): Promise<StillRef[]> {
  await bucket.put(stillKey(sketchId, still), bytes, {
    httpMetadata: { contentType: STILL_MIME },
  });
  const dropped = await recordStill(db, sketchId, still);
  if (dropped.length > 0) {
    try {
      await bucket.delete(dropped.map((drop) => stillKey(sketchId, drop)));
    } catch (error) {
      console.error("間引いた静止画を消せませんでした", sketchId, error);
    }
  }
  return dropped;
}
