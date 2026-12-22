/**
 * 付け直した版の、旧い版から新しい版への対応 (#1173 / ADR 0153 の追記)。
 *
 * 版の ID はコミットの SHA なので、競合の解消で未同期の版を Gist の新しい先端の上に載せ直すと
 * 変わる。旧い ID は、作品の顔として共有された URL (`?rev=`) やスタジオに出した版に残っている。
 *
 * - p5stage が旧い版のコピーを持っている間は、旧い ID のまま旧い版を出す。作品の顔と
 *   スタジオに出した版は片付けの対象にならない (`revision-retention.ts`) ので、ここへは来ない
 * - コピーが片付いた後は Gist にも無いので、この対応を辿って付け直した版を出す
 *
 * **書くのは競合の解消 (#911) で、まだ無い。** 表は空のままで、引く側だけが先に要る。
 */

/** 1 回で辿る付け直しの上限。循環した行があっても止まる。 */
const MAX_HOPS = 100;

/**
 * 旧い版と付け直した版の対応を 1 つ書く文。控えの差し替えと同じ batch に入れて使う
 * (片方だけが残ると、旧い ID がどこにもつながらなくなる)。同期を始めた Gist にだけ書ける。
 */
export function recordRevisionAlias(
  db: D1Database,
  gistId: string,
  revision: string,
  replacedBy: string
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO gist_revision_aliases (gist_id, revision, replaced_by)
       VALUES (?, ?, ?)
       ON CONFLICT (gist_id, revision) DO NOTHING`
    )
    .bind(gistId, revision, replacedBy);
}

/** 付け直しを最後まで辿った版。付け直されていなければ null。 */
export async function findReplacement(
  db: D1Database,
  gistId: string,
  revision: string
): Promise<string | null> {
  const row = await db
    .prepare(
      `WITH RECURSIVE chain (n, revision) AS (
         SELECT 1, a.replaced_by FROM gist_revision_aliases a
          WHERE a.gist_id = ?1 AND a.revision = ?2
         UNION ALL
         SELECT c.n + 1, a.replaced_by
           FROM chain c
           JOIN gist_revision_aliases a
             ON a.gist_id = ?1 AND a.revision = c.revision
          WHERE c.n < ?3
       )
       SELECT revision FROM chain ORDER BY n DESC LIMIT 1`
    )
    .bind(gistId, revision, MAX_HOPS)
    .first<{ revision: string }>();
  return row?.revision ?? null;
}
