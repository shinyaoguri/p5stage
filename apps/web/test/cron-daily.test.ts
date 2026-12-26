/**
 * 日次の Cron の並べ方 (#216)。前のジョブが例外を投げても後ろのジョブが走ること、
 * 順序の縛り (バックフィルが済むまで後段を走らせない) が残ることを確かめる。
 */

import { describe, expect, it } from "vitest";

import { type DailyJobs, runDailyJobs } from "../src/lib/cron/daily";

type JobName = keyof DailyJobs;

const ORDER: readonly JobName[] = [
  "recordDailyStats",
  "foldViews",
  "sweepLiveLeftovers",
  "sealIdleEdits",
  "sweepLiveFrames",
  "wakeStalledSyncs",
  "purgeExpiredSessions",
  "purgeResolvedReports",
  "sweepDeletedSketches",
  "runAssetGc",
  "runRevisionBackfill",
  "runOrphanGistGc",
  "runRevisionRetention",
  "runThumbnailRetirements",
  "runThumbnailGc",
  "runListingHoldBackfill",
];

/**
 * 走った順を記録する偽のジョブ。`failing` に挙げたジョブは例外を投げる。
 * バックフィルの進み具合は既定で「済んだ」。
 */
function fakeJobs(
  options: {
    failing?: readonly JobName[];
    assetBackfillDone?: boolean;
    revisionBackfillDone?: boolean;
  } = {}
) {
  const ran: JobName[] = [];
  const job =
    <T>(name: JobName, value: T) =>
    (): Promise<T> => {
      ran.push(name);
      if (options.failing?.includes(name) === true) {
        return Promise.reject(new Error(`${name} failed`));
      }
      return Promise.resolve(value);
    };
  const jobs: DailyJobs = {
    recordDailyStats: job("recordDailyStats", undefined),
    foldViews: job("foldViews", undefined),
    sweepLiveLeftovers: job("sweepLiveLeftovers", undefined),
    sealIdleEdits: job("sealIdleEdits", undefined),
    sweepLiveFrames: job("sweepLiveFrames", undefined),
    wakeStalledSyncs: job("wakeStalledSyncs", undefined),
    purgeExpiredSessions: job("purgeExpiredSessions", undefined),
    purgeResolvedReports: job("purgeResolvedReports", undefined),
    sweepDeletedSketches: job("sweepDeletedSketches", undefined),
    runAssetGc: job("runAssetGc", {
      backfillDone: options.assetBackfillDone ?? true,
    }),
    runRevisionBackfill: job("runRevisionBackfill", {
      done: options.revisionBackfillDone ?? true,
    }),
    runOrphanGistGc: job("runOrphanGistGc", undefined),
    runRevisionRetention: job("runRevisionRetention", undefined),
    runThumbnailRetirements: job("runThumbnailRetirements", undefined),
    runThumbnailGc: job("runThumbnailGc", undefined),
    runListingHoldBackfill: job("runListingHoldBackfill", undefined),
  };
  return { jobs, ran };
}

describe("runDailyJobs", () => {
  it("すべて済めば、書いた順に 15 個走らせる", async () => {
    // 最後は一覧に載せない理由の埋め戻し (#552)。ほかの進み具合を待たない。
    const { jobs, ran } = fakeJobs();
    const failures: string[] = [];
    await runDailyJobs(jobs, (label) => failures.push(label));
    expect(ran).toEqual(ORDER);
    expect(failures).toEqual([]);
  });

  it("差し替えの予定表の回収が投げても、総当たりの回収は走る (#800)", async () => {
    const { jobs, ran } = fakeJobs({ failing: ["runThumbnailRetirements"] });
    const failures: string[] = [];
    await runDailyJobs(jobs, (label) => failures.push(label));
    expect(ran.slice(-3)).toEqual([
      "runThumbnailRetirements",
      "runThumbnailGc",
      "runListingHoldBackfill",
    ]);
    expect(failures).toEqual(["thumbnail-retirements"]);
  });

  it("片付けた通報の回収が投げても、後ろの回収は走る (#899)", async () => {
    const { jobs, ran } = fakeJobs({ failing: ["purgeResolvedReports"] });
    const failures: string[] = [];
    await runDailyJobs(jobs, (label) => failures.push(label));
    expect(ran).toEqual(ORDER);
    expect(failures).toEqual(["report-retention"]);
  });

  it("孤児の Gist の回収が投げても、古い版の片付けは走る", async () => {
    const { jobs, ran } = fakeJobs({ failing: ["runOrphanGistGc"] });
    await runDailyJobs(jobs, () => {});
    expect(ran).toContain("runRevisionRetention");
  });

  it("途中のジョブが例外を投げても、後ろのジョブは走る", async () => {
    // R2 の一時的な失敗で消し残しの掃除が投げた日も、回収は止まらない。
    const { jobs, ran } = fakeJobs({
      failing: ["sweepLiveLeftovers", "sweepDeletedSketches"],
    });
    const failures: string[] = [];
    await expect(
      runDailyJobs(jobs, (label) => failures.push(label))
    ).resolves.toBeUndefined();
    expect(ran).toEqual(ORDER);
    expect(failures).toEqual(["live-leftovers", "deleted-sketches"]);
  });

  it("一覧に載せない理由の埋め戻しは、バックフィルが済んでいなくても走る (#552)", async () => {
    const { jobs, ran } = fakeJobs({
      assetBackfillDone: false,
      revisionBackfillDone: false,
    });
    await runDailyJobs(jobs, () => {});
    expect(ran.at(-1)).toBe("runListingHoldBackfill");
  });

  it("孤児 blob の回収が投げたら、後段のバックフィルは走らせず、サムネイルの回収は走らせる", async () => {
    const { jobs, ran } = fakeJobs({ failing: ["runAssetGc"] });
    const failures: string[] = [];
    await runDailyJobs(jobs, (label) => failures.push(label));
    expect(ran).not.toContain("runRevisionBackfill");
    expect(ran).not.toContain("runOrphanGistGc");
    expect(ran).not.toContain("runRevisionRetention");
    expect(ran.slice(-2)).toEqual(["runThumbnailGc", "runListingHoldBackfill"]);
    expect(failures).toEqual(["asset-gc"]);
  });

  it("リビジョン台帳のバックフィルが投げたら、孤児の Gist の回収と古い版の片付けは走らせない", async () => {
    const { jobs, ran } = fakeJobs({ failing: ["runRevisionBackfill"] });
    await runDailyJobs(jobs, () => {});
    expect(ran).not.toContain("runOrphanGistGc");
    expect(ran).not.toContain("runRevisionRetention");
    expect(ran.slice(-2)).toEqual(["runThumbnailGc", "runListingHoldBackfill"]);
  });

  it("参照台帳のバックフィルが済んでいなければ、後段を走らせない", async () => {
    const { jobs, ran } = fakeJobs({ assetBackfillDone: false });
    await runDailyJobs(jobs, () => {});
    expect(ran).not.toContain("runRevisionBackfill");
    expect(ran).not.toContain("runOrphanGistGc");
    // 台帳に載る前の参照を `gist_blobs` へ写せないので、古い版のコピーを消さない (#700)。
    expect(ran).not.toContain("runRevisionRetention");
  });

  it("リビジョン台帳のバックフィルが済んでいなければ、孤児の Gist の回収を走らせない", async () => {
    const { jobs, ran } = fakeJobs({ revisionBackfillDone: false });
    await runDailyJobs(jobs, () => {});
    expect(ran).toContain("runRevisionBackfill");
    expect(ran).not.toContain("runOrphanGistGc");
    expect(ran).not.toContain("runRevisionRetention");
  });
});
