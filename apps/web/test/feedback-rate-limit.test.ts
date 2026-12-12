/**
 * 感想を書く頻度の上限 (#535 / ADR 0120 決定 2)。
 *
 * 作りは通報の上限と同じ (`report-rate-limit.test.ts`)。鍵がいいね・通報とぶつからないこと、
 * 429 の形、binding の不調で止めないこと、`wrangler.jsonc` の binding が期間を揃え、
 * namespace をいいね・通報と分けていることを見る。
 */

import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import { reportRateLimitKey } from "../src/lib/moderation/report-rate-limit";
import { likeRateLimitKey } from "../src/lib/sketches/like-rate-limit";
import {
  checkFeedbackRateLimit,
  FEEDBACK_RATE_LIMIT_PERIOD_SECONDS,
  feedbackRateLimitKey,
  type FeedbackRateLimiter,
} from "../src/lib/studios/feedback-rate-limit";

afterEach(() => {
  vi.restoreAllMocks();
});

function fakeLimiter(limit: number): FeedbackRateLimiter {
  const counts = new Map<string, number>();
  return {
    limit({ key }) {
      const count = counts.get(key) ?? 0;
      if (count >= limit) return Promise.resolve({ success: false });
      counts.set(key, count + 1);
      return Promise.resolve({ success: true });
    },
  };
}

describe("checkFeedbackRateLimit", () => {
  it("上限までは通し、超えたら Retry-After 付きの 429 を返す", async () => {
    const limiter = fakeLimiter(1);
    expect(await checkFeedbackRateLimit(limiter, 7)).toBeNull();

    const response = await checkFeedbackRateLimit(limiter, 7);
    expect(response?.status).toBe(429);
    expect(response?.headers.get("Retry-After")).toBe(
      String(FEEDBACK_RATE_LIMIT_PERIOD_SECONDS)
    );
    expect(response?.headers.get("Cache-Control")).toBe("no-store");
    expect(await checkFeedbackRateLimit(limiter, 8)).toBeNull();
  });

  it("鍵はいいね・通報の鍵とぶつからない", () => {
    expect(feedbackRateLimitKey(1)).toBe("feedback:1");
    expect(feedbackRateLimitKey(1)).not.toBe(likeRateLimitKey(1));
    expect(feedbackRateLimitKey(1)).not.toBe(reportRateLimitKey(1));
  });

  it("binding が失敗したら通す", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken: FeedbackRateLimiter = {
      limit: () => Promise.reject(new Error("binding unavailable")),
    };
    expect(await checkFeedbackRateLimit(broken, 7)).toBeNull();
    expect(error).toHaveBeenCalledOnce();
  });

  it("wrangler.jsonc の binding は期間が揃い、いいね・通報と namespace を分けている", () => {
    const config = readFileSync(
      new URL("../wrangler.jsonc", import.meta.url),
      "utf8"
    );
    const block = (name: string) =>
      new RegExp(
        `"name": "${name}",\\s*"namespace_id": "(\\d+)",\\s*"simple": \\{ "limit": \\d+, "period": (\\d+) \\}`
      ).exec(config);
    const feedback = block("FEEDBACK_RATE_LIMITER");
    const like = block("LIKE_RATE_LIMITER");
    const report = block("REPORT_RATE_LIMITER");
    expect(feedback).not.toBeNull();
    expect(feedback?.[2]).toBe(String(FEEDBACK_RATE_LIMIT_PERIOD_SECONDS));
    expect(feedback?.[1]).not.toBe(like?.[1]);
    expect(feedback?.[1]).not.toBe(report?.[1]);
  });
});
