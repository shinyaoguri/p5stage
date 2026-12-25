/**
 * 控えの版を作者の Gist へ送る 1 回分の処理と、次に起きる時刻の決め方 (#982 / ADR 0153)。
 *
 * 起こすのは作者ごとの Durable Object の alarm (`gist-sync-queue.ts`)。ここは時計・D1・R2・
 * GitHub を引数で受け、DO が無くても通しで確かめられる形に保つ。
 *
 * 1 回で送るのは 1 つの Gist。控えの版を親子の順に読み、R2 のコピーからコミットを組み直し、
 * **控えの SHA と一致することを確かめてから** 1 回の push で送る (`gist-push.ts`)。届いた分だけ
 * 控えから消すので、応答を失っても (次の回が「もう届いている」と知る)、送っている間に版が
 * 足されても、欠けも重なりもしない。
 *
 * 待ち方は 3 つに分かれる。
 *
 * - **間隔**: 作者ごとに最短 1 分 (#908 の決定 3)。急ぎの版 (手動保存・提出・編集の終了) は待たない
 * - **待機**: GitHub の制限と一時的な失敗。**急ぎの版も待つ** — 制限中に送り続けると連携ごと
 *   締め出されうる (#705)
 * - **停止**: 待っても直らないもの (`SyncStop`)。その Gist だけを止める
 *
 * Gist が外で編集されていたら、競合しない変更に限って控えの版をその上へ付け直し
 * (`gist-rebase.ts` — #1183)、次の回で送る。統合できなければ `diverged` で止める。
 */

import { matchesGist } from "./gist-binding";
import { GistError } from "../github/gist";
import { pushGistCommits, type GistPushResult } from "../github/gist-push";
import type { GitCommit } from "../github/git-objects";

import {
  buildRevisionCommit,
  completeSync,
  nextDueGist,
  readOutbox,
  stopSync,
  type DueGist,
  type SyncStop,
} from "./gist-outbox";
import { rebaseOutbox, type RebaseRefusal } from "./gist-rebase";
import { RevisionReader } from "./revision-store";

/** 同じ作者の Gist へ送る間隔 (#908 の決定 3)。 */
export const SYNC_INTERVAL_MS = 60_000;

/**
 * 送る間隔の設定 (`GIST_SYNC_INTERVAL_SECONDS`)。**E2E が待ちを縮めるためだけ**にあり
 * (`EDIT_SEAL_IDLE_SECONDS` と同じ形)、本番では設定しない。正の数でなければ既定の 1 分。
 */
export function syncIntervalMs(seconds: string | undefined): number {
  const parsed =
    seconds === undefined || seconds.trim() === ""
      ? Number.NaN
      : Number(seconds);
  return Number.isFinite(parsed) && parsed > 0
    ? Math.round(parsed * 1000)
    : SYNC_INTERVAL_MS;
}

/** 一時的な失敗の後に待つ時間。続くたびに倍にし、上限で止める。 */
export const RETRY_BASE_MS = 60_000;
export const RETRY_MAX_MS = 60 * 60_000;

/**
 * 1 回の push で送る版の数。5 秒おきに実行し続けても 1 分に 12 版なので、ふつうは届かない。
 * 長く送れなかった後 (GitHub の障害・ログアウト) に、1 回の CPU とメモリを抑えるための上限。
 */
export const MAX_SYNC_REVISIONS = 100;

/** 1 回の push で組むオブジェクトの合計 (縮める前)。最初の 1 版は超えていても送る。 */
export const MAX_SYNC_BYTES = 16 * 1024 * 1024;

/** 送る時刻を決めるための覚え書き。DO のストレージに置く。 */
export interface SyncSchedule {
  /** 最後に送った時刻。まだ無ければ 0。 */
  readonly lastSentAt: number;
  /** これより前は GitHub へ送らない。待っていなければ 0。 */
  readonly retryAt: number;
  /** 一時的な失敗が続いた回数。 */
  readonly failures: number;
}

export const INITIAL_SCHEDULE: SyncSchedule = {
  lastSentAt: 0,
  retryAt: 0,
  failures: 0,
};

export interface SyncDeps {
  readonly db: D1Database;
  readonly bucket: R2Bucket;
  /** Gist の Git の宛先 (`githubOrigins().git`)。 */
  readonly gitOrigin: string;
  /** Gist の REST の宛先 (`githubOrigins().api`)。外部編集との統合で読む。 */
  readonly apiOrigin: string;
  /** その作者の有効なセッションのトークン。無ければ null。 */
  readonly tokenFor: (userId: number) => Promise<string | null>;
  /** 404 を受けた Gist が本当に消えたか (`confirmGistGone`)。 */
  readonly isGone: (gistId: string, token: string) => Promise<boolean>;
  /** 消えたと確かめた Gist の作品を凍結する (ADR 0026)。 */
  readonly freeze: (gistId: string, now: number) => Promise<void>;
  readonly clock: () => number;
  /** 送る間隔 (`syncIntervalMs`)。省略は `SYNC_INTERVAL_MS`。 */
  readonly intervalMs?: number;
  /** テストで差し替える。 */
  readonly fetcher?: typeof fetch;
}

/** 1 回の結果。ログに残す (トークンも中身も含まない)。 */
export type SyncOutcome =
  /** 送る版が無い。 */
  | { readonly kind: "idle" }
  /** まだ送る時刻ではない。 */
  | { readonly kind: "early" }
  /** 届いた。`revisions` は控えから消した版の数。 */
  | {
      readonly kind: "synced";
      readonly gistId: string;
      readonly revisions: number;
    }
  /** 外部編集の上へ控えの版を付け直した。次の回で送る。 */
  | {
      readonly kind: "rebased";
      readonly gistId: string;
      readonly revisions: number;
    }
  /** その Gist を止めた。`detail` は外部編集と統合できなかった理由。 */
  | {
      readonly kind: "stopped";
      readonly gistId: string;
      readonly reason: SyncStop;
      readonly detail?: RebaseRefusal;
    }
  /** 有効なセッションが無い・GitHub が認証を断った。作者が戻るまで起きない。 */
  | { readonly kind: "signed_out" }
  /** 待ってやり直す。 */
  | {
      readonly kind: "retry";
      readonly gistId: string | null;
      readonly cause: string;
    };

export interface SyncRun {
  readonly outcome: SyncOutcome;
  readonly schedule: SyncSchedule;
  /** 次に起きる時刻。null なら、新しい版か作者のログインが来るまで起きない。 */
  readonly wakeAt: number | null;
}

/** 起きてよい最も早い時刻。待機は急ぎの版にも効き、間隔は急がない版にだけ効く。 */
export function earliestWake(
  schedule: SyncSchedule,
  urgent: boolean,
  now: number,
  intervalMs: number = SYNC_INTERVAL_MS
): number {
  return Math.max(
    now,
    schedule.retryAt,
    urgent ? 0 : schedule.lastSentAt + intervalMs
  );
}

/**
 * GitHub がトークンを受け付けた上で答えた止め方。止まっても、トークンは通っている。
 * `missing_copy`・`mismatch` は GitHub へ送る前に止めるので、トークンについては何も分からない。
 */
const STOPS_AFTER_GITHUB: ReadonlySet<SyncStop> = new Set([
  "diverged",
  "branch",
  "rejected",
  "gone",
]);

/**
 * 「トークンが無い・GitHub が認証を断ったので送れずにいる」の印を、1 回の結果で改める (#1041)。
 *
 * 作者のエディタが「ログインし直すと続きから送ります」と案内するのに使う。立てるのは
 * `signed_out` だけで、下ろすのは GitHub がトークンを受け付けたと分かったとき (届いた・
 * GitHub の答えで止めた) だけ。送る前に止めた・待ってやり直す・送る版が無いなら、前の印のまま
 * (トークンが通るかはまだ分からない)。ログインし直したときは DO が別に下ろす。
 */
export function signedOutAfter(
  previous: boolean,
  outcome: SyncOutcome
): boolean {
  switch (outcome.kind) {
    case "signed_out":
      return true;
    case "synced":
    case "rebased":
      return false;
    case "stopped":
      return STOPS_AFTER_GITHUB.has(outcome.reason) ? false : previous;
    default:
      return previous;
  }
}

/** 一時的な失敗の後の覚え書き。GitHub が待つ秒数を示していれば、それより短くしない。 */
function backOff(
  schedule: SyncSchedule,
  now: number,
  retryAfterSeconds: number | null
): SyncSchedule {
  const wait = Math.min(RETRY_BASE_MS * 2 ** schedule.failures, RETRY_MAX_MS);
  return {
    ...schedule,
    retryAt: now + Math.max(wait, (retryAfterSeconds ?? 0) * 1000),
    failures: schedule.failures + 1,
  };
}

/** 送る分のコミット。1 つも組めなかったときは、その理由。 */
type Batch =
  | { readonly kind: "ready"; readonly commits: readonly GitCommit[] }
  | { readonly kind: "broken"; readonly reason: SyncStop };

/**
 * 控えの版からコミットを組み直す。途中に組めない版があれば、その手前までを送る
 * (理由は、その版が先頭に来た次の回が残す)。
 */
async function buildBatch(
  deps: SyncDeps,
  userId: number,
  due: DueGist
): Promise<Batch> {
  const entries = await readOutbox(
    deps.db,
    due.gistId,
    due.syncedRevision,
    MAX_SYNC_REVISIONS
  );
  const reader = new RevisionReader(deps, due.gistId);
  const commits: GitCommit[] = [];
  let bytes = 0;
  // 先端につながる版が無い控えは、組み直せない控えと同じに扱う (送れる順が決まらない)。
  let reason: SyncStop = "mismatch";
  for (const entry of entries) {
    const files = await reader.read(entry.revision);
    if (files === null) {
      reason = "missing_copy";
      break;
    }
    const commit = await buildRevisionCommit(userId, files, entry).catch(
      () => null
    );
    if (commit?.sha !== entry.revision) {
      reason = "mismatch";
      break;
    }
    const size = commit.objects.reduce((sum, o) => sum + o.body.length, 0);
    if (commits.length > 0 && bytes + size > MAX_SYNC_BYTES) break;
    commits.push(commit);
    bytes += size;
  }
  return commits.length === 0
    ? { kind: "broken", reason }
    : { kind: "ready", commits };
}

/** 1 回分を送る。次に起きる時刻も決める。**投げない** (失敗は `retry` にする)。 */
export async function runGistSync(
  deps: SyncDeps,
  userId: number,
  schedule: SyncSchedule
): Promise<SyncRun> {
  const interval = deps.intervalMs ?? SYNC_INTERVAL_MS;
  const retry = (
    gistId: string | null,
    cause: string,
    retryAfterSeconds: number | null = null
  ): SyncRun => {
    const next = backOff(schedule, deps.clock(), retryAfterSeconds);
    return {
      outcome: { kind: "retry", gistId, cause },
      schedule: next,
      wakeAt: next.retryAt,
    };
  };
  /** 1 つ片付いた後。控えに残りがあれば、その急ぎに合わせて次を決める。 */
  const settled = async (
    outcome: SyncOutcome,
    next: SyncSchedule
  ): Promise<SyncRun> => {
    const rest = await nextDueGist(deps.db, userId);
    return {
      outcome,
      schedule: next,
      wakeAt:
        rest === null
          ? null
          : earliestWake(next, rest.urgent, deps.clock(), interval),
    };
  };

  let gistId: string | null = null;
  try {
    const now = deps.clock();
    const due = await nextDueGist(deps.db, userId);
    if (due === null) {
      return { outcome: { kind: "idle" }, schedule, wakeAt: null };
    }
    gistId = due.gistId;
    const earliest = earliestWake(schedule, due.urgent, now, interval);
    if (earliest > now) {
      return { outcome: { kind: "early" }, schedule, wakeAt: earliest };
    }

    const stop = async (
      reason: SyncStop,
      tip: string | null = null,
      detail?: RebaseRefusal
    ) => {
      await stopSync(deps.db, due.gistId, reason, tip, deps.clock());
      return settled(
        {
          kind: "stopped",
          gistId: due.gistId,
          reason,
          ...(detail === undefined ? {} : { detail }),
        },
        schedule
      );
    };

    if (!(await matchesGist(deps.db, { gistId: due.gistId, ownerId: userId })))
      return await stop("mismatch");
    const token = await deps.tokenFor(userId);
    if (token === null) {
      return { outcome: { kind: "signed_out" }, schedule, wakeAt: null };
    }

    const batch = await buildBatch(deps, userId, due);
    if (batch.kind === "broken") return await stop(batch.reason);

    /** GitHub の失敗を、待つ・止める・ログインを待つに分ける。それ以外は投げ直す。 */
    const failed = async (error: unknown): Promise<SyncRun> => {
      if (!(error instanceof GistError)) throw error;
      switch (error.kind) {
        case "auth":
          // 起き続けても同じ。戻ってきた合図 (`wake`) が続いても、間隔より速くは試さない。
          return {
            outcome: { kind: "signed_out" },
            schedule: { ...schedule, retryAt: deps.clock() + interval },
            wakeAt: null,
          };
        case "rejected":
          return await stop("rejected");
        case "not_found":
          if (!(await deps.isGone(due.gistId, token))) {
            return retry(due.gistId, error.kind);
          }
          await deps.freeze(due.gistId, deps.clock());
          return await stop("gone");
        default:
          return retry(due.gistId, error.kind, error.retryAfterSeconds);
      }
    };

    let result: GistPushResult;
    try {
      result = await pushGistCommits({
        gitOrigin: deps.gitOrigin,
        gistId: due.gistId,
        token,
        base: due.syncedRevision,
        commits: batch.commits,
        fetcher: deps.fetcher,
      });
    } catch (error) {
      return await failed(error);
    }
    if (result.kind === "conflict") {
      const { reason, remoteTip } = result;
      if (reason !== "diverged" || remoteTip === null) {
        return await stop(reason, remoteTip);
      }
      let rebase;
      try {
        rebase = await rebaseOutbox({
          db: deps.db,
          bucket: deps.bucket,
          apiOrigin: deps.apiOrigin,
          token,
          userId,
          gistId: due.gistId,
          remoteTip,
          clock: deps.clock,
        });
      } catch (error) {
        return await failed(error);
      }
      switch (rebase.kind) {
        // 送ってはいないので、間隔の起点 (`lastSentAt`) は動かさない。続けて送れる。
        case "rebased":
        case "delivered":
          return await settled(
            {
              kind: rebase.kind === "rebased" ? "rebased" : "synced",
              gistId: due.gistId,
              revisions: rebase.revisions,
            },
            { ...schedule, retryAt: 0, failures: 0 }
          );
        case "refused":
          return await stop("diverged", remoteTip, rebase.detail);
        case "broken":
          return await stop(rebase.reason);
        case "unsettled":
          return retry(due.gistId, "unsettled");
        case "moved":
          return await settled({ kind: "idle" }, schedule);
      }
    }

    const sentAt = deps.clock();
    await completeSync(
      deps.db,
      due.gistId,
      due.syncedRevision,
      batch.commits.map((commit) => commit.sha),
      sentAt
    );
    return await settled(
      {
        kind: "synced",
        gistId: due.gistId,
        revisions: batch.commits.length,
      },
      { lastSentAt: sentAt, retryAt: 0, failures: 0 }
    );
  } catch (error) {
    // D1・R2 の不調など。控えは残っているので、待ってからやり直す。
    console.error("Gist への同期に失敗しました", gistId, error);
    return retry(gistId, "internal");
  }
}
