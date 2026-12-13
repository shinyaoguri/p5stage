/**
 * 研究用の統計の受け口 Worker `p5stage-stats` (#824 / ADR 0126)。
 *
 * 本体 (`apps/web`) と分けるのは、呼び出しのログを持たない設定と、研究用の D1 への権限を
 * この Worker にだけ与えるため。処理は src/receiver.ts、累計は src/tally.ts。
 */

import { handleStatsRequest, readAccepting } from "./receiver";

export { StatsTally } from "./tally";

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
} satisfies ExportedHandler<Env>;
