/**
 * 研究用の統計の計測定義 (#824 / ADR 0126 決定 5・6)。
 *
 * 受け口が受けるのは「版と、どの計測か」だけ。余分なキー・未知の値・版違い・増分の指定は
 * 断り、識別子や URL が紛れ込む余地を残さないことを見る。
 */

import { describe, expect, it } from "vitest";

import {
  STATS_MAX_BODY_BYTES,
  STATS_METRICS,
  STATS_SPEC_VERSION,
  STATS_STAGES,
  parseStatsEvent,
  statsEventBody,
} from "../src/stats";

describe("parseStatsEvent", () => {
  it("view は版と計測だけで受ける", () => {
    expect(parseStatsEvent({ v: STATS_SPEC_VERSION, m: "view" })).toEqual({
      v: STATS_SPEC_VERSION,
      m: "view",
    });
  });

  it.each(
    STATS_METRICS.filter((m) => m !== "view").flatMap((m) =>
      STATS_STAGES.map((e) => [m, e] as const)
    )
  )("%s の %s を受ける", (m, e) => {
    expect(parseStatsEvent({ v: STATS_SPEC_VERSION, m, e })).toEqual({
      v: STATS_SPEC_VERSION,
      m,
      e,
    });
  });

  it.each([
    ["オブジェクトでない", "view"],
    ["null", null],
    ["配列", [STATS_SPEC_VERSION, "view"]],
    ["版が無い", { m: "view" }],
    ["版違い", { v: STATS_SPEC_VERSION + 1, m: "view" }],
    ["版が文字列", { v: String(STATS_SPEC_VERSION), m: "view" }],
    ["未知の計測", { v: STATS_SPEC_VERSION, m: "scroll" }],
    ["view に段階", { v: STATS_SPEC_VERSION, m: "view", e: "used" }],
    ["段階が無い", { v: STATS_SPEC_VERSION, m: "code" }],
    ["未知の段階", { v: STATS_SPEC_VERSION, m: "code", e: "opened" }],
    ["増分の指定", { v: STATS_SPEC_VERSION, m: "view", n: 100 }],
    ["作品の ID", { v: STATS_SPEC_VERSION, m: "view", sketch: "abc" }],
    ["URL", { v: STATS_SPEC_VERSION, m: "code", e: "used", url: "https://x" }],
  ])("%s は断る", (_label, body) => {
    expect(parseStatsEvent(body)).toBeNull();
  });
});

describe("statsEventBody", () => {
  it("作った本文は受け口の検証を通り、上限に収まる", () => {
    const events = [
      { v: STATS_SPEC_VERSION, m: "view" } as const,
      { v: STATS_SPEC_VERSION, m: "revision", e: "available" } as const,
    ];
    for (const event of events) {
      const body = statsEventBody(event);
      expect(parseStatsEvent(JSON.parse(body))).toEqual(event);
      expect(new TextEncoder().encode(body).length).toBeLessThan(
        STATS_MAX_BODY_BYTES
      );
    }
  });
});
