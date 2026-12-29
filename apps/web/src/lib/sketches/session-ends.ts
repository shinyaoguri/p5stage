/**
 * 編集の回の終わりの版 (ADR 0156 決定 7)。シークバーが回の境目に長い目盛りを付ける。
 */

/** 渡した版のうち、編集の回の終わりのもの。 */
export async function sessionEnds(
  db: D1Database,
  sketchId: string,
  revisions: readonly string[]
): Promise<ReadonlySet<string>> {
  if (revisions.length === 0) return new Set();
  const { results } = await db
    .prepare(
      `SELECT DISTINCT revision FROM sketch_edit_sessions
        WHERE sketch_id = ?1
          AND revision IN (SELECT value FROM json_each(?2))`
    )
    .bind(sketchId, JSON.stringify(revisions))
    .all<{ revision: string }>();
  return new Set(results.map((row) => row.revision));
}
