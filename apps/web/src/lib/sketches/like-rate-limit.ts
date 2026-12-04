/**
 * いいねを付ける・外す頻度の上限 (#201 / ADR 0033 の決定 1 の補足)。
 *
 * 数えるのは Workers の rate limiting binding (`wrangler.jsonc` の `ratelimits`) で、
 * ここは「誰の数として数えるか」と「超えたときの応答」だけを持つ。上限の値 (60 秒に
 * 20 回) は binding の設定にしか無い。
 *
 * - **鍵はセッションの利用者 ID。** いいねはログインした人しか押せないので、人ごとに
 *   数えられる。IP は教室の端末のように大勢で 1 つを共有しうる (Cloudflare の文書も
 *   鍵に勧めていない)
 * - **作品の有無を確かめる前に数える。** 無い作品・断られる作品への要求も 1 回に
 *   数え、D1 を引く前に断る。スクリプトの連打を安く止めるため
 * - **binding が失敗したら通す。** 制限は乱用を抑える備えで、いいね自体の正しさは
 *   D1 の一意制約と数え直しが守っている。数える側の不調で押せなくしない
 */

/** binding の期間 (秒)。`wrangler.jsonc` の `simple.period` と揃える。 */
export const LIKE_RATE_LIMIT_PERIOD_SECONDS = 60;

/** binding のうち、ここが使う形 (`RateLimit` の部分)。テストで差し替えられるようにする。 */
export interface LikeRateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/**
 * 数える鍵。用途の名前を前に付けるのは、同じ namespace を別の用途と分け合うことに
 * なっても、利用者 ID だけの鍵どうしがぶつからないようにするため。
 */
export function likeRateLimitKey(userId: number): string {
  return `like:${userId}`;
}

/**
 * 上限を超えたときの応答。本文の形は `jsonError` (`lib/http/api.ts`) と揃える。
 *
 * `Retry-After` は期間の長さ。binding は窓の残りを教えないので、「長くても 1 期間
 * 待てば数え直される」上限を出す。人ごとの応答なので共有キャッシュに載せない。
 */
export function likeRateLimitedResponse(): Response {
  return Response.json(
    {
      error: "rate_limited",
      message:
        "いいねの操作が続いたため、少し受け付けを止めています。1 分ほど待ってからお試しください",
    },
    {
      status: 429,
      headers: {
        "Cache-Control": "no-store",
        "Retry-After": String(LIKE_RATE_LIMIT_PERIOD_SECONDS),
      },
    }
  );
}

/**
 * この利用者の 1 回を数え、上限を超えていれば 429 の応答を返す。通すなら `null`。
 *
 * binding が例外を投げたら (数える側の不調) 記録して通す。
 */
export async function checkLikeRateLimit(
  limiter: LikeRateLimiter,
  userId: number
): Promise<Response | null> {
  let success: boolean;
  try {
    ({ success } = await limiter.limit({ key: likeRateLimitKey(userId) }));
  } catch (error) {
    console.error("like-rate-limit", error);
    return null;
  }
  return success ? null : likeRateLimitedResponse();
}
