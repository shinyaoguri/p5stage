/**
 * 日次の Cron 1 起動で走らせる仕事の並べ方 (#216 / ADR 0047)。
 *
 * 仕事そのもの (と、なぜこの順か) は `worker.ts` の `scheduled` が持つ。ここが持つのは
 * **前の仕事の不調が後ろの仕事を止めない**ことと、順序の縛りだけ。
 *
 * - 仕事ごとに失敗を握ってログに残し、次へ進む。どの仕事も進捗を D1 に持ち、次の起動が
 *   続きから拾うので、1 回の失敗は 1 日の遅れで済む。握らないと、たとえば R2 の一時的な
 *   失敗で孤児 blob の回収が投げた日は、後ろの回収が全部走らない
 * - 縛りは残す: 参照台帳のバックフィル (孤児 blob の回収の中) が済むまでリビジョン台帳の
 *   バックフィルを走らせず、それが済むまで孤児の Gist の回収を走らせない。**前段が
 *   投げたら「済んでいない」と読む** — 済んだか分からないまま後段を走らせると、台帳に
 *   無い写しを孤児と見誤りうる
 */

/** 1 起動で走らせる仕事。`worker.ts` が実物を、テストが偽物を渡す。 */
export interface DailyJobs {
  readonly recordDailyStats: () => Promise<unknown>;
  readonly foldViews: () => Promise<unknown>;
  readonly sweepLiveLeftovers: () => Promise<unknown>;
  readonly refreshTrendingScores: () => Promise<unknown>;
  readonly sweepDeletedSketches: () => Promise<unknown>;
  readonly runAssetGc: () => Promise<{ readonly backfillDone: boolean }>;
  readonly runRevisionBackfill: () => Promise<{ readonly done: boolean }>;
  readonly runOrphanGistGc: () => Promise<unknown>;
  readonly runThumbnailGc: () => Promise<unknown>;
}

/** 失敗を書き出す先。既定は `console.error` (Workers のログに残る)。 */
export type ReportFailure = (label: string, error: unknown) => void;

const logFailure: ReportFailure = (label, error) => {
  console.error(`定期実行の仕事が失敗しました: ${label}`, error);
};

/**
 * 1 つの仕事を走らせ、投げたら記録して `undefined` を返す (外へ漏らさない)。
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

/** 日次の仕事を `worker.ts` に書いた順で走らせる。 */
export async function runDailyJobs(
  jobs: DailyJobs,
  report: ReportFailure = logFailure
): Promise<void> {
  const run = <T>(label: string, job: () => Promise<T>) =>
    runIsolated(label, job, report);

  await run("daily-stats", jobs.recordDailyStats);
  await run("view-fold", jobs.foldViews);
  await run("live-leftovers", jobs.sweepLiveLeftovers);
  await run("trending", jobs.refreshTrendingScores);
  await run("deleted-sketches", jobs.sweepDeletedSketches);
  const assets = await run("asset-gc", jobs.runAssetGc);
  if (assets?.backfillDone === true) {
    const revisions = await run("revision-backfill", jobs.runRevisionBackfill);
    if (revisions?.done === true) {
      await run("orphan-gist-gc", jobs.runOrphanGistGc);
    }
  }
  await run("thumbnail-gc", jobs.runThumbnailGc);
}
