/**
 * 感想を書く頻度の上限 (#535 / ADR 0120 決定 2)。
 *
 * 通報の上限 (`lib/moderation/report-rate-limit.ts`) と同じ作り。数えるのは Workers の
 * rate limiting binding (`wrangler.jsonc` の `FEEDBACK_RATE_LIMITER` — いいね・通報とは別の
 * `namespace_id`) で、ここは鍵と超えたときの応答だけを持つ。上限の値 (60 秒に 10 件) は
 * binding の設定にしか無い。
 *
 * - 鍵はセッションの利用者 ID (感想は所属者しか書けない)
 * - 書くときだけ数える (読む・消すは数えない)
 * - binding が失敗したら通す (書けるかの正しさは所属の確認が守る)
 */

import type { LikeRateLimiter } from "../sketches/like-rate-limit";

/** binding の期間 (秒)。`wrangler.jsonc` の `simple.period` と揃える。 */
export const FEEDBACK_RATE_LIMIT_PERIOD_SECONDS = 60;

/** binding のうち、ここが使う形。 */
export type FeedbackRateLimiter = LikeRateLimiter;

/** 数える鍵。用途の名前を前に付ける (ほかの用途の鍵とぶつからないように)。 */
export function feedbackRateLimitKey(userId: number): string {
  return `feedback:${userId}`;
}

/** 上限を超えたときの応答。本文の形は `jsonError` と揃える。 */
export function feedbackRateLimitedResponse(): Response {
  return Response.json(
    {
      error: "rate_limited",
      message:
        "感想が続いたため、少し受け付けを止めています。1 分ほど待ってからお試しください",
    },
    {
      status: 429,
      headers: {
        "Cache-Control": "no-store",
        "Retry-After": String(FEEDBACK_RATE_LIMIT_PERIOD_SECONDS),
      },
    }
  );
}

/** この利用者の 1 回を数え、上限を超えていれば 429 の応答を返す。通すなら `null`。 */
export async function checkFeedbackRateLimit(
  limiter: FeedbackRateLimiter,
  userId: number
): Promise<Response | null> {
  let success: boolean;
  try {
    ({ success } = await limiter.limit({ key: feedbackRateLimitKey(userId) }));
  } catch (error) {
    console.error("feedback-rate-limit", error);
    return null;
  }
  return success ? null : feedbackRateLimitedResponse();
}
