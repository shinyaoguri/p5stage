/**
 * 未ログインの人の、1 表示の要約 (#1342 / ADR 0815 決定 2)。
 */

import { STATS_SPEC_VERSION, parseStatsEvent } from "@p5stage/shared";
import { beforeEach, describe, expect, it } from "vitest";

import type { Target } from "../src/lib/stats/log-recorder";
import { PageSummary } from "../src/lib/stats/page-summary";

const BASE = {
  entry: "plain",
  live: "no",
  lines: "50-99",
  files: "1",
  renderer: "2d",
  assets: "none",
  history: "2-9",
  origin: "original",
} as const;
const BOTH = new Set(["code", "revision"] as const);
const see = (...targets: Target[]) => new Set(targets);

let now = 0;
let summary: PageSummary;
const wait = (seconds: number) => {
  now += seconds * 1000;
};

beforeEach(() => {
  now = 1_000;
  summary = new PageSummary(() => now);
});

describe("見えていた時間", () => {
  it("見えている間だけを対象ごとに足し、重なった時間は全体に 1 度だけ足す", () => {
    wait(100);
    summary.setVisible(see("work"));
    wait(8);
    summary.setVisible(see("work", "code"));
    wait(4);
    summary.setVisible(see());
    wait(500);
    summary.setVisible(see("past"));
    wait(3);
    expect(summary.build(BASE, BOTH)).toMatchObject({
      work: "10",
      sourceCode: "3",
      past: "3",
      any: "10",
    });
  });

  it.each([
    [2.999, "0"],
    [3, "3"],
    [59.999, "30"],
    [60, "60"],
    [600, "600"],
    [90_000, "600"],
  ])("%d 秒は %s の区間", (seconds, band) => {
    summary.setVisible(see("work"));
    wait(seconds);
    expect(summary.build(BASE, BOTH)?.work).toBe(band);
  });

  it("何も見えなかった表示は要約を作らない", () => {
    wait(10);
    summary.setVisible(see());
    expect(summary.build(BASE, BOTH)).toBeNull();
  });
});

describe("操作", () => {
  beforeEach(() => summary.setVisible(see("work")));
  const code = (to = "open") => summary.operate("code", { to });
  const past = (back = "1") => summary.operate("revision", { back });

  it("できなかった・しなかった・したを分ける", () => {
    expect(summary.build(BASE, new Set(["code"]))).toMatchObject({
      code: "unused",
      revision: "unavailable",
      moves: "none",
    });
    code();
    expect(summary.build(BASE, BOTH)).toMatchObject({
      code: "used",
      revision: "unused",
    });
  });

  it("隠す・最新へ戻す・派生は、操作に数えない", () => {
    code("closed");
    past("latest");
    summary.operate("remix", {});
    expect(summary.build(BASE, BOTH)).toMatchObject({
      code: "unused",
      revision: "unused",
    });
  });

  it("隣り合う操作の順を区別し、くり返しは 1 回とする", () => {
    code();
    code("closed");
    code();
    past();
    expect(summary.build(BASE, BOTH)?.moves).toBe("code-revision");
    code();
    past();
    expect(summary.build(BASE, BOTH)?.moves).toBe("both");
  });

  it("受け口の検証を通る形になる", () => {
    code();
    const s = summary.build(BASE, BOTH);
    const event = { v: STATS_SPEC_VERSION, m: "page", s };
    expect(parseStatsEvent(event)).toEqual(event);
  });
});
