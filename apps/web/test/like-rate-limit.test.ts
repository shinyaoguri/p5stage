/**
 * いいねの頻度の上限 (#201 / ADR 0033 の決定 1 の補足)。
 *
 * 数えるのは rate limiting binding で、ここで見るのはその使い方 — **人ごとの鍵で
 * 数えること**、超えたら `Retry-After` 付き・`no-store` の 429 を返すこと、
 * binding の不調ではいいねを止めないこと。期間の値が `wrangler.jsonc` と揃って
 * いることもここで見る。
 */

import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  checkLikeRateLimit,
  LIKE_RATE_LIMIT_PERIOD_SECONDS,
  likeRateLimitKey,
  type LikeRateLimiter,
} from "../src/lib/sketches/like-rate-limit";

/** 鍵ごとに `limit` 回まで通す偽の binding (本物の 1 つの窓の中と同じ振る舞い)。 */
function fakeLimiter(limit: number): LikeRateLimiter & { keys: string[] } {
  const counts = new Map<string, number>();
  const keys: string[] = [];
  return {
    keys,
    limit({ key }) {
      keys.push(key);
      const count = counts.get(key) ?? 0;
      if (count >= limit) return Promise.resolve({ success: false });
      counts.set(key, count + 1);
      return Promise.resolve({ success: true });
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("checkLikeRateLimit", () => {
  it("上限までは通し、超えたら 429 を返す", async () => {
    const limiter = fakeLimiter(2);
    expect(await checkLikeRateLimit(limiter, 7)).toBeNull();
    expect(await checkLikeRateLimit(limiter, 7)).toBeNull();

    const response = await checkLikeRateLimit(limiter, 7);
    expect(response?.status).toBe(429);
  });

  it("429 は Retry-After 付きで、共有キャッシュに載せない", async () => {
    const response = await checkLikeRateLimit(fakeLimiter(0), 7);
    expect(response).not.toBeNull();
    expect(response?.headers.get("Retry-After")).toBe(
      String(LIKE_RATE_LIMIT_PERIOD_SECONDS)
    );
    expect(response?.headers.get("Cache-Control")).toBe("no-store");
    // 本文は jsonError と同じ形。画面はこの message をそのまま知らせに出す。
    const body = (await response?.json()) as {
      error: string;
      message: string;
    };
    expect(body.error).toBe("rate_limited");
    expect(body.message).not.toBe("");
  });

  it("利用者ごとに数える (ほかの人の連打で止まらない)", async () => {
    const limiter = fakeLimiter(1);
    expect(await checkLikeRateLimit(limiter, 1)).toBeNull();
    expect(await checkLikeRateLimit(limiter, 1)).not.toBeNull();
    expect(await checkLikeRateLimit(limiter, 2)).toBeNull();
    expect(limiter.keys).toEqual([
      likeRateLimitKey(1),
      likeRateLimitKey(1),
      likeRateLimitKey(2),
    ]);
  });

  it("鍵は用途の名前と利用者 ID から作る", () => {
    expect(likeRateLimitKey(20250812)).toBe("like:20250812");
    expect(likeRateLimitKey(1)).not.toBe(likeRateLimitKey(11));
  });

  it("binding が失敗したら通す (いいねそのものは止めない)", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken: LikeRateLimiter = {
      limit: () => Promise.reject(new Error("binding unavailable")),
    };
    expect(await checkLikeRateLimit(broken, 7)).toBeNull();
    expect(error).toHaveBeenCalledOnce();
  });

  it("期間が wrangler.jsonc の binding と揃っている", () => {
    const config = readFileSync(
      new URL("../wrangler.jsonc", import.meta.url),
      "utf8"
    );
    expect(config).toContain('"name": "LIKE_RATE_LIMITER"');
    expect(config).toMatch(
      new RegExp(`"period":\\s*${LIKE_RATE_LIMIT_PERIOD_SECONDS}\\b`)
    );
  });
});
