/**
 * 定期処理は、本番と手元でだけ動く (#1235 / ADR 1214)。
 *
 * Beta は本番と同じ D1・R2 を使う。Beta でも動くと、同じ回収と集計が 2 つの版で二重に走る。
 */

import { environmentOrigins, type Environment } from "@p5stage/shared";
import { beforeEach, expect, it, vi } from "vitest";

import { clientSecretName } from "../src/lib/http/environment";
import worker from "../src/worker";

const mocks = vi.hoisted(() => ({
  env: {} as Record<string, unknown>,
  runDailyJobs: vi.fn(async () => undefined),
}));
vi.mock("cloudflare:workers", () => ({
  env: mocks.env,
  waitUntil: () => undefined,
  DurableObject: class {},
}));
vi.mock("@astrojs/cloudflare/entrypoints/server", () => ({ default: {} }));
vi.mock("../src/lib/cron/daily", () => ({ runDailyJobs: mocks.runDailyJobs }));

function setup(name: Environment) {
  Object.assign(mocks.env, environmentOrigins(name), {
    GITHUB_CLIENT_ID: "test-client",
    PUBLIC_STATS_ORIGIN: "",
    PUBLIC_CF_WEB_ANALYTICS_TOKEN: "",
  });
  if (name !== "production") mocks.env.P5STAGE_ENVIRONMENT = name;
  mocks.env[clientSecretName(mocks.env.P5STAGE_ENVIRONMENT)] = "dummy";
}
const run = () => (worker.scheduled as unknown as () => Promise<void>)();

beforeEach(() => {
  for (const key of Object.keys(mocks.env)) delete mocks.env[key];
  mocks.runDailyJobs.mockClear();
});

it.each(["beta", "dev"] as const)(
  "%s ではジョブを 1 つも起こさない",
  async (name) => {
    setup(name);
    await run();
    expect(mocks.runDailyJobs).not.toHaveBeenCalled();
  }
);

it("本番では起こす", async () => {
  setup("production");
  await run();
  expect(mocks.runDailyJobs).toHaveBeenCalledOnce();
});
