/**
 * 作者ごとに Gist への同期を起こす Durable Object (#982 / ADR 0153)。
 *
 * **ここは時計だけを持つ。** 届いていない版も、止めた理由も D1 にあり (`gist-outbox.ts`)、
 * 送る処理は `gist-sync.ts` が持つ。DO のストレージに置くのは、作者の ID と次に送ってよい時刻の
 * 覚え書き (`SyncSchedule`) と、トークンを断られて送れずにいるかの印 (#1041) だけで、失われても
 * 日次の Cron (`wakeStalledSyncs`) が起こし直せば控えから続きが始まる (印は次に送るときに付け直す)。
 *
 * DO にするのは、要求の外で動き続けるため (作者がタブを閉じても送り切る) と、同じ作者の送信を
 * 1 本に並べるため。alarm は 1 つの DO で同時に 2 つ走らない。1 つの作者に 1 つの DO が対応する
 * (名前は利用者の ID)。
 *
 * **トークンはここに置かない。** 送る時点で D1 のセッションから開く (ADR 0009)。ログアウトすれば
 * その時点から送れなくなる。
 */

import { DurableObject, env as workerEnv } from "cloudflare:workers";

import { fetchGist } from "../github/gist";
import { confirmGistGone } from "../github/gist-gone";
import { githubOrigins, readOAuthConfig, tokenKey } from "../session/context";
import { readUserToken } from "../session/store";

import { countLongUnsynced, listStalledAuthors } from "./gist-outbox";
import {
  earliestWake,
  INITIAL_SCHEDULE,
  runGistSync,
  signedOutAfter,
  syncIntervalMs,
  type SyncDeps,
  type SyncSchedule,
} from "./gist-sync";
import { markGistDeletedByGist } from "./store";

const USER_KEY = "user";
const SCHEDULE_KEY = "schedule";
/** トークンが無い・GitHub が認証を断ったので送れずにいるか (#1041。`signedOutAfter`)。 */
const SIGNED_OUT_KEY = "signedOut";

/**
 * 送り手だけが知っている、作者のエディタへ返す様子 (#1041)。未同期の版の数と止めた理由は
 * D1 にあるので、ここには持たない。
 */
export interface SyncSignal {
  /** トークンが無い・GitHub が認証を断ったので、ログインし直すまで送れずにいる。 */
  readonly signedOut: boolean;
}

export class GistSyncQueue extends DurableObject<Env> {
  /**
   * 控えに版が増えた・作者が戻ってきた。送ってよい最も早い時刻に起きる。
   *
   * `urgent` は、間隔を待たずに送る版があるか。呼ぶのは控えへ書いた後 (起きたときに D1 を読む)。
   * `signedIn` はログインし直した合図 (#1041)。新しいトークンで送れるはずなので、断られた印を
   * 下ろす (送る時刻は変えない — 断られた後の待ちはそのまま守る)。
   *
   * 今の様子を返す。保存のたびに呼ぶので、エディタへの答えはここで一緒に返し、問い合わせを
   * 増やさない。
   */
  async wake(
    userId: number,
    urgent: boolean,
    signedIn = false
  ): Promise<SyncSignal> {
    await this.ctx.storage.put(USER_KEY, userId);
    if (signedIn) await this.ctx.storage.put(SIGNED_OUT_KEY, false);
    await this.#wakeBy(
      earliestWake(
        await this.#schedule(),
        urgent,
        Date.now(),
        this.#intervalMs()
      )
    );
    return this.status();
  }

  /** 今の様子 (#1041)。起こさない。 */
  async status(): Promise<SyncSignal> {
    return { signedOut: await this.#signedOut() };
  }

  override async alarm(): Promise<void> {
    const userId = await this.ctx.storage.get<number>(USER_KEY);
    if (userId === undefined) return;

    const { outcome, schedule, wakeAt } = await runGistSync(
      this.#deps(),
      userId,
      await this.#schedule()
    );
    await this.ctx.storage.put(SCHEDULE_KEY, schedule);
    const signedOut = await this.#signedOut();
    const next = signedOutAfter(signedOut, outcome);
    if (next !== signedOut) await this.ctx.storage.put(SIGNED_OUT_KEY, next);
    if (wakeAt !== null) await this.#wakeBy(wakeAt);
    if (outcome.kind !== "idle" && outcome.kind !== "early") {
      console.log(`gist-sync ${JSON.stringify({ userId, ...outcome })}`);
    }
  }

  async #signedOut(): Promise<boolean> {
    return (await this.ctx.storage.get<boolean>(SIGNED_OUT_KEY)) === true;
  }

  async #schedule(): Promise<SyncSchedule> {
    return (
      (await this.ctx.storage.get<SyncSchedule>(SCHEDULE_KEY)) ??
      INITIAL_SCHEDULE
    );
  }

  /**
   * その時刻までに起きる。**既にもっと早く起きる予定があれば動かさない** — 送っている間に
   * 急ぎの版が来て掛けた alarm を、送り終えた側が 1 分後へ延ばさないため。
   */
  async #wakeBy(at: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > at) await this.ctx.storage.setAlarm(at);
  }

  #deps(): SyncDeps {
    const origins = githubOrigins();
    return {
      db: this.env.DB,
      bucket: this.env.CONTENT,
      gitOrigin: origins.git,
      apiOrigin: origins.api,
      tokenFor: async (userId) =>
        readUserToken(
          this.env.DB,
          await tokenKey(readOAuthConfig()),
          userId,
          Date.now()
        ),
      isGone: (gistId, token) =>
        confirmGistGone(() => fetchGist(origins.api, token, gistId)),
      freeze: (gistId, now) => markGistDeletedByGist(this.env.DB, gistId, now),
      clock: Date.now,
      intervalMs: this.#intervalMs(),
    };
  }

  #intervalMs(): number {
    const values = this.env as unknown as Record<string, string | undefined>;
    return syncIntervalMs(values.GIST_SYNC_INTERVAL_SECONDS);
  }
}

/**
 * DO の答えを読む。答えの無い DO (本番の更新の途中で、まだ前の版のコードで動いている) なら、
 * 断られていないと読む (ADR 0158)。
 */
function readSignal(value: unknown): SyncSignal {
  const signedOut = (value as { signedOut?: unknown } | null | undefined)
    ?.signedOut;
  return { signedOut: signedOut === true };
}

function queueOf(userId: number) {
  const queue = workerEnv.GIST_SYNC_QUEUE;
  return queue.get(queue.idFromName(String(userId)));
}

/**
 * 作者の DO に、控えに版があることを知らせる。`signedIn` はログインし直した合図 (#1041)。
 * 今の様子を返す。
 */
export async function wakeGistSync(
  userId: number,
  urgent: boolean,
  signedIn = false
): Promise<SyncSignal> {
  return readSignal(await queueOf(userId).wake(userId, urgent, signedIn));
}

/** 作者の DO の今の様子 (#1041)。起こさない。 */
export async function readSyncSignal(userId: number): Promise<SyncSignal> {
  return readSignal(await queueOf(userId).status());
}

/** 1 回の起動で起こす作者の数。DO を 1 人 1 回起こすだけで、送るのは DO の側。 */
export const STALLED_SYNC_LIMIT = 100;

/** 控えに 1 時間より長く残っている版を、滞留とみなす。 */
export const STALLED_SYNC_AGE_MS = 60 * 60_000;

/** 届かないまま 30 日を超えた版を、長く残っている版としてログに数える (#1226)。 */
export const LONG_UNSYNCED_AGE_MS = 30 * 24 * 60 * 60_000;

/**
 * 送られずに残った版のある作者の DO を起こす (日次の Cron)。alarm や DO のストレージが
 * 失われたときの網で、ふつうは 0 件。1 件の失敗で残りを止めない。
 *
 * あわせて、長く届いていない版の量をログに残す (`long`)。**期限で消すことはしない** (#1226 /
 * ADR 0153 の追記)。
 */
export async function wakeStalledSyncs(now: number): Promise<void> {
  const authors = await listStalledAuthors(
    workerEnv.DB,
    now - STALLED_SYNC_AGE_MS,
    now,
    STALLED_SYNC_LIMIT
  );
  let failed = 0;
  for (const userId of authors) {
    try {
      await wakeGistSync(userId, false);
    } catch (error) {
      failed += 1;
      console.error("Gist への同期を起こせませんでした", userId, error);
    }
  }
  const long = await countLongUnsynced(
    workerEnv.DB,
    now - LONG_UNSYNCED_AGE_MS
  );
  console.log(
    `gist-sync-stalled ${JSON.stringify({
      woken: authors.length - failed,
      failed,
      limited: authors.length >= STALLED_SYNC_LIMIT,
      long,
    })}`
  );
}
