/**
 * 通報の頻度の上限 (#451 / ADR 0085 の決定 1)。
 *
 * 作りはいいねの上限と同じ (`like-rate-limit.test.ts`)。ここでは鍵がいいねとぶつからない
 * こと、429 の形、binding の不調で止めないこと、`wrangler.jsonc` の binding が期間と
 * namespace をいいねと分けていることを見る。
 */

import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  checkReportRateLimit,
  REPORT_RATE_LIMIT_PERIOD_SECONDS,
  reportRateLimitKey,
  type ReportRateLimiter,
} from "../src/lib/moderation/report-rate-limit";
import { likeRateLimitKey } from "../src/lib/sketches/like-rate-limit";

afterEach(() => {
  vi.restoreAllMocks();
});

function fakeLimiter(limit: number): ReportRateLimiter {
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

describe("checkReportRateLimit", () => {
  it("上限までは通し、超えたら Retry-After 付きの 429 を返す", async () => {
    const limiter = fakeLimiter(1);
    expect(await checkReportRateLimit(limiter, 7)).toBeNull();

    const response = await checkReportRateLimit(limiter, 7);
    expect(response?.status).toBe(429);
    expect(response?.headers.get("Retry-After")).toBe(
      String(REPORT_RATE_LIMIT_PERIOD_SECONDS)
    );
    expect(response?.headers.get("Cache-Control")).toBe("no-store");
    // ほかの人は止めない。
    expect(await checkReportRateLimit(limiter, 8)).toBeNull();
  });

  it("鍵はいいねの鍵とぶつからない", () => {
    expect(reportRateLimitKey(1)).toBe("report:1");
    expect(reportRateLimitKey(1)).not.toBe(likeRateLimitKey(1));
  });

  it("binding が失敗したら通す", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken: ReportRateLimiter = {
      limit: () => Promise.reject(new Error("binding unavailable")),
    };
    expect(await checkReportRateLimit(broken, 7)).toBeNull();
    expect(error).toHaveBeenCalledOnce();
  });

  it("wrangler.jsonc の binding は期間が揃い、いいねと namespace を分けている", () => {
    const config = readFileSync(
      new URL("../wrangler.jsonc", import.meta.url),
      "utf8"
    );
    const block = (name: string) =>
      new RegExp(
        `"name": "${name}",\\s*"namespace_id": "(\\d+)",\\s*"simple": \\{ "limit": \\d+, "period": (\\d+) \\}`
      ).exec(config);
    const report = block("REPORT_RATE_LIMITER");
    const like = block("LIKE_RATE_LIMITER");
    expect(report).not.toBeNull();
    expect(like).not.toBeNull();
    expect(report?.[2]).toBe(String(REPORT_RATE_LIMIT_PERIOD_SECONDS));
    expect(report?.[1]).not.toBe(like?.[1]);
  });
});
