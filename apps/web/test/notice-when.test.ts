/** お知らせの時刻の言葉 (#1561)。 */

import { describe, expect, it } from "vitest";

import { timeLeft, timeSince } from "../src/lib/notices/when";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** 端末の時計で 12/28 10:00。 */
const NOW = new Date(2026, 11, 28, 10).getTime();

describe("timeSince", () => {
  it.each([
    [10_000, "今", "now"],
    [3.9 * MINUTE, "3 分前", "3m ago"],
    [5 * HOUR, "5 時間前", "5h ago"],
    // 24 時間を過ぎたら、時間ではなく日付で数える。
    [25 * HOUR, "昨日", "yesterday"],
    [35 * HOUR, "一昨日", "2d ago"],
    [10 * 24 * HOUR, "10 日前", "10d ago"],
    // 端末の時計が遅れているとき。
    [-5 * MINUTE, "今", "now"],
  ])("%d ミリ秒前", (elapsed, ja, en) => {
    expect(timeSince(NOW - elapsed, NOW, "ja")).toBe(ja);
    expect(timeSince(NOW - elapsed, NOW, "en")).toBe(en);
  });
});

it("締切までの残りは、長めに言わない", () => {
  expect(timeLeft(NOW + 5.9 * HOUR, NOW, "ja")).toBe("あと 5 時間");
  expect(timeLeft(NOW + 5.9 * HOUR, NOW, "en")).toBe("5 h left");
  expect(timeLeft(NOW + 59 * MINUTE, NOW, "ja")).toBe("あと 59 分");
  expect(timeLeft(NOW + 1000, NOW, "ja")).toBe("あと 1 分");
});
