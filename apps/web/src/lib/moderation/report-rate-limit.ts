/**
 * 通報の頻度の上限 (#451 / ADR 0085 の決定 1)。
 *
 * いいねの上限 (`lib/sketches/like-rate-limit.ts`) と同じ作り。数えるのは Workers の
 * rate limiting binding (`wrangler.jsonc` の `REPORT_RATE_LIMITER` — いいねとは別の
 * `namespace_id`) で、ここは鍵と超えたときの応答だけを持つ。上限の値 (60 秒に 10 回) は
 * binding の設定にしか無い。
 *
 * - 鍵はセッションの利用者 ID (通報はログインした人しかできない)
 * - 作品を引く前に数える (無い作品への連打も D1 に届かない)
 * - binding が失敗したら通す (通報の正しさは D1 の一意制約が守る)
 */

import type { LikeRateLimiter } from "../sketches/like-rate-limit";

/** binding の期間 (秒)。`wrangler.jsonc` の `simple.period` と揃える。 */
export const REPORT_RATE_LIMIT_PERIOD_SECONDS = 60;

/** binding のうち、ここが使う形。 */
export type ReportRateLimiter = LikeRateLimiter;

/** 数える鍵。用途の名前を前に付ける (いいねの鍵とぶつからないように)。 */
export function reportRateLimitKey(userId: number): string {
  return `report:${userId}`;
}

/** 上限を超えたときの応答。本文の形は `jsonError` と揃える。 */
export function reportRateLimitedResponse(): Response {
  return Response.json(
    {
      error: "rate_limited",
      message:
        "通報が続いたため、少し受け付けを止めています。1 分ほど待ってからお試しください",
    },
    {
      status: 429,
      headers: {
        "Cache-Control": "no-store",
        "Retry-After": String(REPORT_RATE_LIMIT_PERIOD_SECONDS),
      },
    }
  );
}

/** この利用者の 1 回を数え、上限を超えていれば 429 の応答を返す。通すなら `null`。 */
export async function checkReportRateLimit(
  limiter: ReportRateLimiter,
  userId: number
): Promise<Response | null> {
  let success: boolean;
  try {
    ({ success } = await limiter.limit({ key: reportRateLimitKey(userId) }));
  } catch (error) {
    console.error("report-rate-limit", error);
    return null;
  }
  return success ? null : reportRateLimitedResponse();
}
