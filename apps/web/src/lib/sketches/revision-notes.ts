/**
 * 版に付ける作者のメモ (#1566 / ADR 1566)。
 *
 * 台帳の版の行に付く。**誰に見せてよいかはここでは見ない。** 版の一覧に並べた版の分だけを引けば、
 * 編集の途中の版や引っ込めた回の版のメモは、版と同じ線で伏せられる。
 */

import { replacementSql } from "./revision-aliases";

/** 渡した版のうち、メモのあるもの。 */
export async function notesOf(
  db: D1Database,
  gistId: string,
  revisions: readonly string[]
): Promise<ReadonlyMap<string, string>> {
  if (revisions.length === 0) return new Map();
  const { results } = await db
    .prepare(
      `SELECT revision, body FROM revision_notes
        WHERE gist_id = ?1
          AND revision IN (SELECT value FROM json_each(?2))`
    )
    .bind(gistId, JSON.stringify(revisions))
    .all<{ revision: string; body: string }>();
  return new Map(results.map((row) => [row.revision, row.body]));
}

/** その Gist のメモのすべて。**作者本人にだけ返す** (伏せた版の分も入る)。 */
export async function allNotes(
  db: D1Database,
  gistId: string
): Promise<{ revision: string; note: string }[]> {
  const { results } = await db
    .prepare(
      `SELECT revision, body AS note FROM revision_notes WHERE gist_id = ?`
    )
    .bind(gistId)
    .all<{ revision: string; note: string }>();
  return results.map(({ revision, note }) => ({ revision, note }));
}

/**
 * メモを書く・直す・消す (空なら消す)。p5stage が持っていない版なら false。
 *
 * 競合の解消で付け直された版 (ADR 0153 の追記) の旧い ID を、開いたままの画面が送ってくることがある。
 * 付け直した先に書く。
 */
export async function writeNote(
  db: D1Database,
  gistId: string,
  revision: string,
  note: string,
  now: number
): Promise<boolean> {
  const target = replacementSql("?1", "?2");
  const held = db
    .prepare(
      `SELECT 1 AS held FROM gist_revisions
        WHERE gist_id = ?1 AND revision = ${target}`
    )
    .bind(gistId, revision);
  const write =
    note === ""
      ? db
          .prepare(
            `DELETE FROM revision_notes
              WHERE gist_id = ?1 AND revision = ${target}`
          )
          .bind(gistId, revision)
      : db
          .prepare(
            `INSERT INTO revision_notes (gist_id, revision, body, updated_at)
             SELECT gist_id, revision, ?3, ?4 FROM gist_revisions
              WHERE gist_id = ?1 AND revision = ${target}
             ON CONFLICT (gist_id, revision) DO UPDATE
               SET body = excluded.body, updated_at = excluded.updated_at`
          )
          .bind(gistId, revision, note, now);
  const [found] = await db.batch([held, write]);
  return (found?.results.length ?? 0) > 0;
}

/** 付け直した版へメモを移す文。`map` は `{ from, to }` の配列の JSON。新しい版が台帳に載った後に流す。 */
export function moveNotes(
  db: D1Database,
  gistId: string,
  map: string
): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE OR REPLACE revision_notes
          SET revision = (SELECT json_extract(m.value, '$.to')
                            FROM json_each(?2) AS m
                           WHERE json_extract(m.value, '$.from')
                                 = revision_notes.revision)
        WHERE gist_id = ?1
          AND revision IN (SELECT json_extract(value, '$.from')
                             FROM json_each(?2))`
    )
    .bind(gistId, map);
}
