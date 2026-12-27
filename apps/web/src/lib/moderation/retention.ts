/**
 * 片付けた通報の回収 (#899 / ADR 0138)。日次の Cron から走る。
 *
 * 運営が片付けた通報 (`reports.resolved_at` あり) は、片付けてから `REPORT_RETENTION_MS`
 * (90 日) たったら行ごと消す。片付けた行を読むコードは無く、同じ人がもう一度通報したときの
 * 数え直しも新しい行で足りる (`store.ts` の `submitReport`)。残す理由は作者の異議に答える
 * ことだけなので、**対象が今も処分中の間は、期限を過ぎても残す** — 外したままの作品・制限中の
 * スタジオ・非表示の感想には、いつでも異議が来うる (利用規約の第 7 条は期限を設けていない)。
 * 処分を戻すか対象が消えたら、次の起動で期限を過ぎた分を消す。
 *
 * 処分中かどうかは種類ごとに対象の表を見る (作品とスタジオの ID が同じ文字列でも混ざらない)。
 * 感想は付いたスタジオが消えていれば、誰にも見えないので処分中と数えない。
 *
 * 単体テスト: `test/report-retention.test.ts` (Node 同梱の SQLite に実際のマイグレーションを
 * 当てて確かめる)。
 */

/** 片付けてから消すまでの期間。ポリシーの第 3 条「通報」と合わせる。 */
export const REPORT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

/** 1 回の DELETE で消す行の上限。 */
export const REPORT_PURGE_BATCH = 500;

/**
 * 1 起動で DELETE を繰り返す上限 (= このジョブの D1 の予算。ADR 0047)。通報はごく少ないので、
 * ふつうは 1 回で尽きる。溜まっていても次の起動が続きを消す。
 */
export const REPORT_PURGE_MAX_ROUNDS = 5;

export interface ReportPurgeResult {
  /** 消した行の数。 */
  readonly deleted: number;
  /** DELETE を投げた回数 (D1 のクエリ数)。 */
  readonly rounds: number;
}

/**
 * 期限を過ぎ、対象が処分中でない片付けた通報を消す。失敗は投げる (`runDailyJobs` が捕捉する)。
 */
export async function purgeResolvedReports(
  db: D1Database,
  now: number
): Promise<ReportPurgeResult> {
  const cutoff = now - REPORT_RETENTION_MS;
  const statement = db
    .prepare(
      `DELETE FROM reports
        WHERE id IN (
          SELECT r.id
            FROM reports r
           WHERE r.resolved_at IS NOT NULL
             AND r.resolved_at <= ?
             AND NOT (
               (r.target_type = 'sketch' AND EXISTS (
                  SELECT 1 FROM sketches s
                   WHERE s.id = r.target_id
                     AND s.moderation_hold IS NOT NULL
                     AND s.deleted_at IS NULL))
               OR (r.target_type = 'studio' AND EXISTS (
                  SELECT 1 FROM studios st
                   WHERE st.id = r.target_id
                     AND st.moderation_hold IS NOT NULL
                     AND st.deleted_at IS NULL))
               OR (r.target_type = 'feedback' AND EXISTS (
                  SELECT 1 FROM studio_feedback f
                    JOIN studios st ON st.id = f.studio_id
                   WHERE f.id = r.target_id
                     AND f.moderation_hold IS NOT NULL
                     AND st.deleted_at IS NULL))
               OR (r.target_type = 'collection' AND EXISTS (
                  SELECT 1 FROM user_collections c
                   WHERE c.id = r.target_id
                     AND c.moderation_hold IS NOT NULL))
             )
           LIMIT ?
        )`
    )
    .bind(cutoff, REPORT_PURGE_BATCH);

  let deleted = 0;
  let rounds = 0;
  while (rounds < REPORT_PURGE_MAX_ROUNDS) {
    const result = await statement.run();
    rounds += 1;
    const changes = result.meta.changes ?? 0;
    deleted += changes;
    // 上限に満たなければ、期限を過ぎた分は尽きた。
    if (changes < REPORT_PURGE_BATCH) break;
  }
  if (deleted > 0) {
    console.info(`片付けた通報を ${deleted} 件消しました`);
  }
  return { deleted, rounds };
}
