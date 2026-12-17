/**
 * 作者ごとに Gist への同期を起こす Durable Object (#982 / ADR 0153)。
 *
 * **ここは時計だけを持つ。** 届いていない版も、止めた理由も D1 にあり (`gist-outbox.ts`)、
 * 送る処理は `gist-sync.ts` が持つ。DO のストレージに置くのは、作者の ID と次に送ってよい時刻の
 * 覚え書き (`SyncSchedule`) だけで、失われても日次の Cron (`wakeStalledSyncs`) が起こし直せば
 * 控えから続きが始まる。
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

import { listStalledAuthors } from "./gist-outbox";
import {
  earliestWake,
  INITIAL_SCHEDULE,
  runGistSync,
  syncIntervalMs,
  type SyncDeps,
  type SyncSchedule,
} from "./gist-sync";
import { markGistDeletedByGist } from "./store";

const USER_KEY = "user";
const SCHEDULE_KEY = "schedule";

export class GistSyncQueue extends DurableObject<Env> {
  /**
   * 控えに版が増えた・作者が戻ってきた。送ってよい最も早い時刻に起きる。
   *
   * `urgent` は、間隔を待たずに送る版があるか。呼ぶのは控えへ書いた後 (起きたときに D1 を読む)。
   */
  async wake(userId: number, urgent: boolean): Promise<void> {
    await this.ctx.storage.put(USER_KEY, userId);
    await this.#wakeBy(
      earliestWake(
        await this.#schedule(),
        urgent,
        Date.now(),
        this.#intervalMs()
      )
    );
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
    if (wakeAt !== null) await this.#wakeBy(wakeAt);
    if (outcome.kind !== "idle" && outcome.kind !== "early") {
      console.log(`gist-sync ${JSON.stringify({ userId, ...outcome })}`);
    }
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
      // 届いた時点で区切った顔の版を、その作品の同期チャネルから全員へ流す (#1017)。
      announce: async (sketchId, revision) => {
        const channel = this.env.SKETCH_CHANNEL;
        await channel.get(channel.idFromName(sketchId)).publish(revision, true);
      },
      clock: Date.now,
      intervalMs: this.#intervalMs(),
    };
  }

  #intervalMs(): number {
    const values = this.env as unknown as Record<string, string | undefined>;
    return syncIntervalMs(values.GIST_SYNC_INTERVAL_SECONDS);
  }
}

/** 作者の DO に、控えに版があることを知らせる。 */
export async function wakeGistSync(
  userId: number,
  urgent: boolean
): Promise<void> {
  const queue = workerEnv.GIST_SYNC_QUEUE;
  await queue.get(queue.idFromName(String(userId))).wake(userId, urgent);
}

/** 1 回の起動で起こす作者の数。DO を 1 人 1 回起こすだけで、送るのは DO の側。 */
export const STALLED_SYNC_LIMIT = 100;

/** 控えに 1 時間より長く残っている版を、滞留とみなす。 */
export const STALLED_SYNC_AGE_MS = 60 * 60_000;

/**
 * 送られずに残った版のある作者の DO を起こす (日次の Cron)。alarm や DO のストレージが
 * 失われたときの網で、ふつうは 0 件。1 件の失敗で残りを止めない。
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
  console.log(
    `gist-sync-stalled ${JSON.stringify({
      woken: authors.length - failed,
      failed,
      limited: authors.length >= STALLED_SYNC_LIMIT,
    })}`
  );
}
