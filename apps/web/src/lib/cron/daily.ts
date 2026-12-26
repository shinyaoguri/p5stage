/**
 * 日次の Cron 1 起動で走らせるジョブの並べ方 (#216 / ADR 0047)。
 *
 * ジョブそのもの (と、なぜこの順か) は `worker.ts` の `scheduled` が持つ。ここが持つのは
 * **前のジョブの不調が後ろのジョブを止めない**ことと、順序の縛りだけ。
 *
 * - ジョブごとに失敗を捕捉してログに残し、次へ進む。どのジョブも進捗を D1 に持ち、
 *   次の起動が続きから再開するので、1 回の失敗は 1 日の遅れで済む。捕捉しないと、
 *   たとえば R2 の一時的な失敗で孤児 blob の回収が投げた日は、後ろの回収が全部走らない
 * - 縛りは残す: 参照台帳のバックフィル (孤児 blob の回収の中) が済むまでリビジョン台帳の
 *   バックフィルを走らせず、それが済むまで孤児の Gist の回収と、古い版のコピーの片付け
 *   (#700) を走らせない。**前段が
 *   投げたら「済んでいない」と読む** — 済んだか分からないまま後段を走らせると、台帳に
 *   無いコピーを孤児と見誤りうる
 */

/** 1 起動で走らせるジョブ。`worker.ts` が実物を、テストが偽物を渡す。 */
export interface DailyJobs {
  readonly recordDailyStats: () => Promise<unknown>;
  readonly foldViews: () => Promise<unknown>;
  readonly sweepLiveLeftovers: () => Promise<unknown>;
  readonly sealIdleEdits: () => Promise<unknown>;
  readonly sweepLiveFrames: () => Promise<unknown>;
  readonly wakeStalledSyncs: () => Promise<unknown>;
  readonly purgeExpiredSessions: () => Promise<unknown>;
  readonly purgeResolvedReports: () => Promise<unknown>;
  readonly sweepDeletedSketches: () => Promise<unknown>;
  readonly runAssetGc: () => Promise<{ readonly backfillDone: boolean }>;
  readonly runRevisionBackfill: () => Promise<{ readonly done: boolean }>;
  readonly runOrphanGistGc: () => Promise<unknown>;
  readonly runRevisionRetention: () => Promise<unknown>;
  readonly runThumbnailRetirements: () => Promise<unknown>;
  readonly runThumbnailGc: () => Promise<unknown>;
  readonly runListingHoldBackfill: () => Promise<unknown>;
}

/** 失敗を書き出す先。既定は `console.error` (Workers のログに残る)。 */
export type ReportFailure = (label: string, error: unknown) => void;

const logFailure: ReportFailure = (label, error) => {
  console.error(`定期実行のジョブが失敗しました: ${label}`, error);
};

/**
 * 1 つのジョブを走らせ、投げたら記録して `undefined` を返す (外へ波及させない)。
 */
export async function runIsolated<T>(
  label: string,
  job: () => Promise<T>,
  report: ReportFailure = logFailure
): Promise<T | undefined> {
  try {
    return await job();
  } catch (error) {
    report(label, error);
    return undefined;
  }
}

/** 日次のジョブを `worker.ts` に書いた順で走らせる。 */
export async function runDailyJobs(
  jobs: DailyJobs,
  report: ReportFailure = logFailure
): Promise<void> {
  const run = <T>(label: string, job: () => Promise<T>) =>
    runIsolated(label, job, report);

  await run("daily-stats", jobs.recordDailyStats);
  await run("view-fold", jobs.foldViews);
  await run("live-leftovers", jobs.sweepLiveLeftovers);
  // 区切り損ねた編集の回 (#679)。ライブの後始末 (DO の突き合わせ — 作者がいなければ
  // そこで区切る) の後に、DO が区切れなかった分だけを区切る。サムネイルの回収より前に
  // 置く — 区切りが顔のサムネイルを進めた後で、残す版を数える。
  await run("edit-seal", jobs.sealIdleEdits);
  // 消し損ねた作業中だけの画像 (#919 / ADR 0144)。ライブの後始末が起こした DO が消した後に、
  // 期限を過ぎて残ったものだけを消す。R2 の一覧 1 回ほどの軽いジョブ。
  await run("live-frames", jobs.sweepLiveFrames);
  // Gist へ送られずに残った版 (#982 / ADR 0153)。作者の DO を起こすだけの軽いジョブ。
  await run("gist-sync-stalled", jobs.wakeStalledSyncs);
  // 期限の切れたセッション (#1284)。次の通報と同じく、D1 の DELETE 数本だけの軽いジョブ。
  await run("session-retention", jobs.purgeExpiredSessions);
  // 片付けてから 90 日たった通報 (#899 / ADR 0138)。D1 の DELETE 数本だけの軽いジョブで、
  // R2 を走査する回収に押し出されないよう、その前に置く。
  await run("report-retention", jobs.purgeResolvedReports);
  await run("deleted-sketches", jobs.sweepDeletedSketches);
  const assets = await run("asset-gc", jobs.runAssetGc);
  if (assets?.backfillDone === true) {
    const revisions = await run("revision-backfill", jobs.runRevisionBackfill);
    if (revisions?.done === true) {
      await run("orphan-gist-gc", jobs.runOrphanGistGc);
      // 最新 N 版と止めた版の外のコピーを片付ける (#700 / ADR 0109)。台帳に載る前の
      // コピーや参照を消さないよう、両方のバックフィルが済んだ起動でだけ走らせる。
      await run("revision-retention", jobs.runRevisionRetention);
    }
  }
  // 差し替えで外れたサムネイル (#800 / ADR 0134)。区切り (顔の 1 枚を進める) の後に、
  // 予定表の期限の来た行だけを読む軽いジョブ。総当たりの回収より先に置く。
  await run("thumbnail-retirements", jobs.runThumbnailRetirements);
  await run("thumbnail-gc", jobs.runThumbnailGc);
  await run("listing-hold-backfill", jobs.runListingHoldBackfill);
}
