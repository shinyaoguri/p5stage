/**
 * 受け口の Worker の設定 (`wrangler.jsonc`。#824 / ADR 0126 決定 6)。
 *
 * 呼び出しのログを残さないこと、preview のワイルドカードに先に拾われないこと、本番は止めた
 * 状態で出ること、本体の Worker が研究用の D1 に触れないことを、設定ファイルそのものから見る。
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parseConfigFileTextToJson } from "typescript";
import { describe, expect, it } from "vitest";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function config(app: string, file = "wrangler.jsonc"): any {
  const path = join(import.meta.dirname, "..", "..", app, file);
  const { config, error } = parseConfigFileTextToJson(
    path,
    readFileSync(path, "utf8")
  );
  if (error) throw new Error(String(error.messageText));
  return config;
}

const stats = config("stats");
const web = config("web");

describe("p5stage-stats の wrangler.jsonc", () => {
  it("呼び出しのログとログの転送を使わない", () => {
    expect(stats.observability).toEqual({ enabled: false });
    expect(stats.logpush).toBe(false);
    expect(stats.tail_consumers).toBeUndefined();
  });

  it("stats.p5stage.org を Custom Domain と個別の Route の両方で受ける (#788)", () => {
    expect(stats.routes).toContainEqual({
      pattern: "stats.p5stage.org",
      custom_domain: true,
    });
    expect(stats.routes).toContainEqual({
      pattern: "stats.p5stage.org/*",
      zone_name: "p5stage.org",
    });
  });

  it("本番は数えない状態で出し、受けるのは本体のオリジンだけ", () => {
    expect(stats.vars.STATS_ACCEPTING).toBe("false");
    expect(stats.vars.PUBLIC_WEB_ORIGIN).toBe(web.vars.PUBLIC_WEB_ORIGIN);
  });

  it("数え始めるまで、本体も送らない (#1335)", () => {
    if (stats.vars.STATS_ACCEPTING !== "true") {
      expect(web.vars.PUBLIC_STATS_ORIGIN).toBe("");
    }
  });

  it("研究用の D1 はこの Worker だけが持つ", () => {
    const [d1] = stats.d1_databases;
    expect(d1.database_name).toBe("p5stage-stats");
    const webIds = web.d1_databases.map(
      (entry: { database_id: string }) => entry.database_id
    );
    expect(webIds).not.toContain(d1.database_id);
  });

  it("本体は記録の entrypoint だけに結び付け、Beta と Dev は結び付けない (ADR 0815)", () => {
    expect(web.services).toEqual([
      {
        binding: "RESEARCH_LOG",
        service: stats.name,
        entrypoint: "ResearchLog",
      },
    ]);
    for (const target of ["beta", "dev"]) {
      expect(
        config("web", `wrangler.${target}.jsonc`).services
      ).toBeUndefined();
    }
  });

  it("保持の期限を過ぎた記録を消す Cron を毎日動かす (ADR 0815)", () => {
    expect(stats.triggers.crons).toHaveLength(1);
    const [minute, hour, day, month, weekday] =
      stats.triggers.crons[0].split(" ");
    expect([minute, hour]).toEqual([
      expect.stringMatching(/^\d+$/),
      expect.stringMatching(/^\d+$/),
    ]);
    expect([day, month, weekday]).toEqual(["*", "*", "*"]);
  });

  it("rate limit の namespace_id は本体と重ならない", () => {
    const ids = (entries: { namespace_id: string }[]) =>
      entries.map((entry) => entry.namespace_id);
    const mine = ids(stats.ratelimits);
    for (const id of ids(web.ratelimits)) expect(mine).not.toContain(id);
  });
});
