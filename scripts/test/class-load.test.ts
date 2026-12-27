import { describe, expect, it } from "vitest";

import {
  Budget,
  checkTarget,
  LOAD_HOST,
  LoadStopped,
  percentile,
} from "../class-load.ts";
import {
  isolatedConfig,
  LOAD_BUCKETS,
  LOAD_NAME,
} from "../class-load-config.ts";
import { readEnvironments } from "../environments.ts";

/** 授業の一斉アクセスの測定 (#801) が、本番などへ負荷をかけず、決めた量で止まること。 */
describe("負荷をかけてよい宛先", () => {
  it("手元と、測る間だけ置くホストを通す", () => {
    expect(checkTarget("http://localhost:8798")).toBe("http://localhost:8798");
    expect(checkTarget(`https://${LOAD_HOST}`)).toBe(`https://${LOAD_HOST}`);
  });

  it.each([
    "https://p5stage.org",
    "https://beta.p5stage.org",
    "https://dev.p5stage.org",
    "https://api.github.com",
    `http://${LOAD_HOST}`,
    `https://${LOAD_HOST}:8443`,
    `https://${LOAD_HOST}/explore`,
    "https://localhost.example.com",
  ])("%s は断る", (origin) => {
    expect(() => checkTarget(origin)).toThrow("負荷をかけてよい宛先ではない");
  });
});

describe("止める条件", () => {
  const limits = { requests: 3, timeMs: 1000, failureRate: 0.02 };

  it("要求の数が上限に届いたら、次を送らせない", () => {
    const budget = new Budget(limits);
    budget.spend();
    budget.note();
    budget.spend();
    expect(() => budget.spend()).toThrow(LoadStopped);
    expect(budget.requests).toBe(3);
  });

  it("時間の上限を過ぎたら、次を送らせない", () => {
    let now = 0;
    const budget = new Budget(limits, () => now);
    now = 1000;
    budget.spend();
    now = 1001;
    expect(() => budget.spend()).toThrow("時間の上限");
  });
});

it("分位は並べた値の中から選ぶ", () => {
  const values = Array.from({ length: 100 }, (_, i) => 100 - i);
  expect(percentile(values, 0.5)).toBe(50);
  expect(percentile(values, 0.95)).toBe(95);
  expect(percentile([7], 0.99)).toBe(7);
  expect(percentile([], 0.5)).toBeNull();
});

describe("測定用の Worker の設定", () => {
  const environments = readEnvironments();
  /** ビルド結果は、本番の設定に既定の欄を足したもの。 */
  const built = { ...environments.production.web, main: "entry.mjs" };
  const config = isolatedConfig(built, { databaseId: "db", key: "secret" });

  it("本番・Beta・Dev の名前と保存先を 1 つも含まない", () => {
    const text = JSON.stringify(config);
    for (const name of ["production", "beta", "dev"] as const) {
      const { web } = environments[name];
      expect(config.name).not.toBe(web.name);
      for (const value of [
        ...web.d1_databases.flatMap((d) => [d.database_id, d.database_name]),
        ...web.r2_buckets.map((b) => b.bucket_name),
        ...web.ratelimits.map((r) => r.namespace_id),
        web.vars.PUBLIC_WEB_ORIGIN!,
        web.vars.GITHUB_CLIENT_ID!,
      ]) {
        expect(text).not.toContain(`"${value}"`);
      }
    }
    for (const field of ["services", "analytics_engine_datasets", "account_id"])
      expect(config).not.toHaveProperty(field);
  });

  it("経路は専用のホストだけで、定期実行を持たない", () => {
    expect(config).toMatchObject({
      name: LOAD_NAME,
      workers_dev: false,
      routes: [{ pattern: `${LOAD_HOST}/*` }],
      triggers: { crons: [] },
      r2_buckets: Object.values(LOAD_BUCKETS).map((bucket_name) => ({
        bucket_name,
      })),
    });
  });

  it("GitHub の宛先はループバックで、合言葉を持つ", () => {
    expect(config.vars).toMatchObject({
      GITHUB_TEST_ORIGIN: "http://127.0.0.1:9",
      LOAD_KEY: "secret",
    });
  });
});
