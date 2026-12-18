/**
 * 作業中だけの画像を送る頻度の上限 (#919 / ADR 0144)。
 *
 * 感想・通報の上限と同じ作り (`lib/studios/feedback-rate-limit.ts`)。数えるのは Workers の rate
 * limiting binding (`wrangler.jsonc` の `LIVE_FRAME_RATE_LIMITER`) で、ここは鍵と超えたときの
 * 応答だけを持つ。上限の値 (60 秒に 20 回) は binding の設定にしか無い。
 *
 * エディタは 1 作品あたり 15 秒に 1 枚まで (60 秒に 4 枚) しか送らないので、5 作品を同時に
 * 開いて書いていても届かない。超えるのはエディタを通さない連打だけ。
 *
 * 編集の回ごとの静止画 (#447 の段 2 / #1040) も同じ binding で、**鍵を分けて**数える
 * (`checkStillRateLimit`)。binding は鍵ごとに数えるので、作業中の画像と静止画は互いの枠を
 * 食わない。どちらもエディタが保存の着地で撮って送る画像で、上限の値を分ける理由が無い。
 */

import type { LikeRateLimiter } from "../sketches/like-rate-limit";

/** binding の期間 (秒)。`wrangler.jsonc` の `simple.period` と揃える。 */
export const LIVE_FRAME_RATE_LIMIT_PERIOD_SECONDS = 60;

/** 数える鍵。 */
export function liveFrameRateLimitKey(userId: number): string {
  return `live-frame:${userId}`;
}

/** 編集の回ごとの静止画を数える鍵 (#1040)。作業中の画像とは別に数える。 */
export function stillRateLimitKey(userId: number): string {
  return `still:${userId}`;
}

/** この利用者の 1 回を数え、上限を超えていれば 429 の応答を返す。通すなら `null`。 */
export function checkLiveFrameRateLimit(
  limiter: LikeRateLimiter,
  userId: number
): Promise<Response | null> {
  return checkImageRateLimit(limiter, liveFrameRateLimitKey(userId));
}

/** 静止画の 1 回を数える。作法は {@link checkLiveFrameRateLimit} と同じ。 */
export function checkStillRateLimit(
  limiter: LikeRateLimiter,
  userId: number
): Promise<Response | null> {
  return checkImageRateLimit(limiter, stillRateLimitKey(userId));
}

async function checkImageRateLimit(
  limiter: LikeRateLimiter,
  key: string
): Promise<Response | null> {
  try {
    const { success } = await limiter.limit({ key });
    if (success) return null;
  } catch (error) {
    // 数えられないだけで止めない (置けるかの正しさは所有者と版の確認が守る)。
    console.error("live-frame-rate-limit", error);
    return null;
  }
  return Response.json(
    { error: "rate_limited", message: "画像の送信が続いています" },
    {
      status: 429,
      headers: {
        "Cache-Control": "no-store",
        "Retry-After": String(LIVE_FRAME_RATE_LIMIT_PERIOD_SECONDS),
      },
    }
  );
}
