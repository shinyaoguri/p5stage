/**
 * 研究用の統計の受け口 Worker `p5stage-stats` (#824 / ADR 0126)。
 *
 * 本体 (`apps/web`) と分けるのは、呼び出しのログを持たない設定と、研究用の D1 への権限を
 * この Worker にだけ与えるため。処理は src/receiver.ts、累計は src/tally.ts。
 * ログイン中の人の操作の記録は、外からではなく、本体が service binding で `ResearchLog` を
 * 呼んで渡す (ADR 0815 決定 3)。Cron (wrangler.jsonc の triggers) は毎日、保持の期限を
 * 過ぎた記録を D1 から消す。月次の件数は消さない (ADR 0815 決定 6)。
 */

import { WorkerEntrypoint } from "cloudflare:workers";

import {
  appendEvents,
  eraseOwnLog,
  isRecording,
  purgeExpiredLog,
  readOwnLog,
  setRecording,
  startVisit,
  type OwnLogCursor,
  type OwnLogPage,
} from "./log-store";
import { handleStatsRequest, readAccepting } from "./receiver";

export { StatsTally } from "./tally";

/**
 * 本体だけが呼べる口。`userId` は本体がセッションで確かめた利用者。
 * 受け付けていない間 (`STATS_ACCEPTING`) は訪問を始めず、操作も入れない。止める・取り出す・
 * 消すは、受け付けていない間も効く。
 */
export class ResearchLog extends WorkerEntrypoint<Env> {
  isRecording(userId: number): Promise<boolean> {
    return isRecording(this.env.STATS_DB, userId);
  }

  setRecording(userId: number, recording: boolean): Promise<void> {
    return setRecording(this.env.STATS_DB, userId, recording);
  }

  async startVisit(userId: number): Promise<string | null> {
    if (!readAccepting(this.env.STATS_ACCEPTING)) return null;
    return startVisit(this.env.STATS_DB, userId, new Date());
  }

  async append(
    userId: number,
    visitId: string,
    events: unknown
  ): Promise<boolean> {
    if (!readAccepting(this.env.STATS_ACCEPTING)) return false;
    return appendEvents(this.env.STATS_DB, userId, visitId, events, new Date());
  }

  read(userId: number, cursor: OwnLogCursor | null): Promise<OwnLogPage> {
    return readOwnLog(this.env.STATS_DB, userId, cursor);
  }

  erase(userId: number): Promise<void> {
    return eraseOwnLog(this.env.STATS_DB, userId);
  }
}

export default {
  async fetch(request, env): Promise<Response> {
    return handleStatsRequest(
      request,
      {
        webOrigin: env.PUBLIC_WEB_ORIGIN,
        accepting: readAccepting(env.STATS_ACCEPTING),
        limiter: env.STATS_RATE_LIMITER,
        tally: (month, buckets) =>
          env.STATS_TALLY.get(env.STATS_TALLY.idFromName(month)).add(
            month,
            buckets
          ),
        now: () => new Date(),
      },
      request.cf ?? {}
    );
  },
  async scheduled(controller, env): Promise<void> {
    await purgeExpiredLog(env.STATS_DB, new Date(controller.scheduledTime));
  },
} satisfies ExportedHandler<Env>;
