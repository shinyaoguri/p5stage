/**
 * 作業中だけの画像を送る頻度の上限 (#919 / ADR 0144)。作りは感想の上限と同じ
 * (`feedback-rate-limit.test.ts`)。
 */

import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import { LIVE_FRAME_CAPTURE_INTERVAL_MS } from "../src/lib/live/live-frame";
import {
  checkLiveFrameRateLimit,
  LIVE_FRAME_RATE_LIMIT_PERIOD_SECONDS,
} from "../src/lib/live/live-frame-rate-limit";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("checkLiveFrameRateLimit", () => {
  it("通れば null、超えたら Retry-After 付きの 429 を返す", async () => {
    const limit = vi
      .fn()
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: false });
    expect(await checkLiveFrameRateLimit({ limit }, 7)).toBeNull();
    const response = await checkLiveFrameRateLimit({ limit }, 7);
    expect(response?.status).toBe(429);
    expect(response?.headers.get("Retry-After")).toBe(
      String(LIVE_FRAME_RATE_LIMIT_PERIOD_SECONDS)
    );
    expect(limit).toHaveBeenLastCalledWith({ key: "live-frame:7" });
  });

  it("binding が失敗したら通す", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const limit = () => Promise.reject(new Error("binding unavailable"));
    expect(await checkLiveFrameRateLimit({ limit }, 7)).toBeNull();
  });

  it("wrangler.jsonc の binding は期間が揃い、namespace が重ならず、エディタの送り方より緩い", () => {
    const config = readFileSync(
      new URL("../wrangler.jsonc", import.meta.url),
      "utf8"
    );
    const blocks = [
      ...config.matchAll(
        /"name": "(\w+_RATE_LIMITER)",\s*"namespace_id": "(\d+)",\s*"simple": \{ "limit": (\d+), "period": (\d+) \}/g
      ),
    ];
    const ids = blocks.map((block) => block[2]);
    expect(new Set(ids).size).toBe(ids.length);
    const own = blocks.find((block) => block[1] === "LIVE_FRAME_RATE_LIMITER");
    expect(own?.[4]).toBe(String(LIVE_FRAME_RATE_LIMIT_PERIOD_SECONDS));
    // 3 作品を同時に書いていても届かない。
    const perSketch =
      (LIVE_FRAME_RATE_LIMIT_PERIOD_SECONDS * 1000) /
      LIVE_FRAME_CAPTURE_INTERVAL_MS;
    expect(Number(own?.[3])).toBeGreaterThanOrEqual(perSketch * 3);
  });
});
