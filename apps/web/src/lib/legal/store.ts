/**
 * 利用規約への同意の読み書き (D1 — #290 / ADR 0045)。
 *
 * 表は追記だけ (`0026_terms_acceptances.sql`)。同じ版への二度目の同意は捨てて、
 * 最初に同意した時刻を残す。版が有効か (同意を求めるか) の判断はここでは持たず、
 * 呼び出し側が `config.ts` の版を渡す。
 */

/** その人が、その版の規約に同意しているか。 */
export async function hasAcceptedTerms(
  db: D1Database,
  userId: number,
  version: string
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS accepted FROM terms_acceptances
        WHERE user_id = ? AND version = ?`
    )
    .bind(userId, version)
    .first<{ accepted: number }>();
  return row !== null;
}

/**
 * 同意を記録する。冪等 (同じ版へ何度同意しても行は 1 つで、時刻は最初のまま)。
 */
export async function recordTermsAcceptance(
  db: D1Database,
  userId: number,
  version: string,
  now: number
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO terms_acceptances (user_id, version, accepted_at)
       VALUES (?, ?, ?)
       ON CONFLICT(user_id, version) DO NOTHING`
    )
    .bind(userId, version, now)
    .run();
}
