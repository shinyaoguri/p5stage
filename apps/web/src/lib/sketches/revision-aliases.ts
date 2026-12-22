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
 * 書くのは、Gist の外部編集と競合しない変更の自動の統合 (`gist-rebase.ts` — #1183)。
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

/**
 * 台帳の行 (`alias`) が、付け直された旧い版ではないという条件。旧い版の行はコピーが片付くまで
 * 残る (旧い ID で開ける) が、一覧に並べると同じ版が新旧の ID で二重に出る。
 */
export function notReplacedSql(alias: string): string {
  return `NOT EXISTS (SELECT 1 FROM gist_revision_aliases a
                       WHERE a.gist_id = ${alias}.gist_id
                         AND a.revision = ${alias}.revision)`;
}

/**
 * 付け直しを最後まで辿った版の式 (付け直されていなければ `revision` のまま)。`gistId` と
 * `revision` は SQL の式。
 */
export function replacementSql(gistId: string, revision: string): string {
  return `(
    WITH RECURSIVE replaced (n, revision) AS (
      SELECT 0, ${revision}
      UNION ALL
      SELECT p.n + 1, a.replaced_by
        FROM replaced p
        JOIN gist_revision_aliases a
          ON a.gist_id = ${gistId} AND a.revision = p.revision
       WHERE p.n < ${MAX_HOPS}
    )
    SELECT p.revision FROM replaced p ORDER BY p.n DESC LIMIT 1)`;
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
