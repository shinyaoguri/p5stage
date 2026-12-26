/**
 * 期限の切れたセッションの回収 (#1284)。日次の Cron から走る。
 *
 * `readSession` は期限の切れた行をその場で消すが、それは同じ cookie がもう一度来たときだけ。
 * 戻ってこない利用者の行 (暗号化した GitHub のトークンを含む) が残り続けないよう、ここで消す。
 * 期限の切れた行を読むコードは無い (Gist への同期も `readUserToken` が期限で絞る)。
 */

/** 1 回の DELETE で消す行の上限。 */
export const SESSION_PURGE_BATCH = 1_000;

/** 1 起動で DELETE を繰り返す上限 (= このジョブの D1 の予算。ADR 0047)。残りは次の起動が消す。 */
export const SESSION_PURGE_MAX_ROUNDS = 5;

/** 期限の切れたセッションを消し、消した行の数を返す。失敗は投げる (`runDailyJobs` が捕捉する)。 */
export async function purgeExpiredSessions(
  db: D1Database,
  now: number
): Promise<number> {
  const statement = db
    .prepare(
      `DELETE FROM sessions
        WHERE id IN (SELECT id FROM sessions WHERE expires_at <= ? LIMIT ?)`
    )
    .bind(now, SESSION_PURGE_BATCH);

  let deleted = 0;
  for (let round = 0; round < SESSION_PURGE_MAX_ROUNDS; round += 1) {
    const changes = (await statement.run()).meta.changes ?? 0;
    deleted += changes;
    // 上限に満たなければ、期限の切れた分は尽きた。
    if (changes < SESSION_PURGE_BATCH) break;
  }
  if (deleted > 0) {
    console.info(`期限の切れたセッションを ${deleted} 件消しました`);
  }
  return deleted;
}
