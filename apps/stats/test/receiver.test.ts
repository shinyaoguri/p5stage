/**
 * 受け口 (#824 / ADR 0126 決定 6・8)。
 *
 * 本体のオリジンからの、検証を通る 1 件だけを数える。止めている間 (`accepting` が偽) は
 * 数えない。断る理由は応答の状態だけで伝え、本文を返さない。
 */

import { STATS_MAX_BODY_BYTES, STATS_SPEC_VERSION } from "@p5stage/shared";
import { describe, expect, it } from "vitest";

import type { StatsBucket, StatsGeo } from "../src/classify";
import {
  handleStatsRequest as receive,
  readAccepting,
  type ReceiverDeps,
  type StatsRateLimiter,
} from "../src/receiver";

const WEB = "https://p5stage.org";
const URL_ = "https://stats.p5stage.org/v1/events";
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15";
const VIEW = JSON.stringify({ v: STATS_SPEC_VERSION, m: "view" });

/** 国を書かないテストは、日本からの送信として通す。 */
const handleStatsRequest = (
  request: Request,
  deps: ReceiverDeps,
  geo: StatsGeo = { country: "JP" }
) => receive(request, deps, geo);

function setup(overrides: Partial<ReceiverDeps> = {}) {
  const calls: { month: string; buckets: StatsBucket[] }[] = [];
  const deps: ReceiverDeps = {
    webOrigin: WEB,
    accepting: true,
    tally: (month, buckets) => {
      calls.push({ month, buckets });
      return Promise.resolve();
    },
    now: () => new Date("2026-12-31T15:00:00Z"),
    ...overrides,
  };
  return { deps, calls };
}

function post(
  body: string = VIEW,
  init: {
    url?: string;
    origin?: string | null;
    method?: string;
    ua?: string;
  } = {}
): Request {
  const headers = new Headers({
    "Content-Type": "text/plain",
    "User-Agent": init.ua ?? UA,
  });
  if (init.origin !== null) headers.set("Origin", init.origin ?? WEB);
  headers.set("CF-Connecting-IP", "192.0.2.1");
  const method = init.method ?? "POST";
  return new Request(init.url ?? URL_, {
    method,
    headers,
    body: method === "GET" || method === "HEAD" ? null : body,
  });
}

describe("handleStatsRequest", () => {
  it("本体からの 1 件を JST の月で数え、本文の無い 204 を返す", async () => {
    const { deps, calls } = setup();
    const response = await handleStatsRequest(post(), deps, {
      country: "JP",
      regionCode: "13",
    });
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.month).toBe("2027-01");
    expect(calls[0]?.buckets.map((b) => b.dimension)).toEqual([
      "total",
      "country",
      "jp_region",
      "os",
      "device",
    ]);
  });

  it.each([
    [
      "パス違い",
      post(VIEW, { url: "https://stats.p5stage.org/v1/other" }),
      404,
    ],
    ["GET", post(VIEW, { method: "GET" }), 405],
    ["クエリ付き", post(VIEW, { url: `${URL_}?id=1` }), 400],
    ["Origin が無い", post(VIEW, { origin: null }), 403],
    [
      "作品の実行オリジン",
      post(VIEW, { origin: "https://s-abcdefgh.p5stage.org" }),
      403,
    ],
    ["sandbox の iframe", post(VIEW, { origin: "null" }), 403],
    ["上限を超える本文", post(" ".repeat(STATS_MAX_BODY_BYTES) + VIEW), 413],
    ["JSON でない", post("view"), 400],
    [
      "余分なキー",
      post(JSON.stringify({ v: STATS_SPEC_VERSION, m: "view", n: 9 })),
      400,
    ],
  ])("%s は断って数えない", async (_label, request, status) => {
    const { deps, calls } = setup();
    expect((await handleStatsRequest(request, deps)).status).toBe(status);
    expect(calls).toHaveLength(0);
  });

  it("止めている間は検証だけして数えない", async () => {
    const { deps, calls } = setup({ accepting: false });
    expect((await handleStatsRequest(post(), deps)).status).toBe(204);
    expect(calls).toHaveLength(0);
    // 止めていても、不正な本文は断る
    expect((await handleStatsRequest(post("{}"), deps)).status).toBe(400);
  });

  it("自動の巡回は数えない", async () => {
    const { deps, calls } = setup();
    const response = await handleStatsRequest(
      post(VIEW, { ua: "Googlebot/2.1" }),
      deps
    );
    expect(response.status).toBe(204);
    expect(calls).toHaveLength(0);
  });

  it("連打は接続元ごとに 429 で断り、binding の不調では止めない", async () => {
    const keys: string[] = [];
    const limiter: StatsRateLimiter = {
      limit: ({ key }) => {
        keys.push(key);
        return Promise.resolve({ success: keys.length <= 1 });
      },
    };
    const { deps, calls } = setup({ limiter });
    expect((await handleStatsRequest(post(), deps)).status).toBe(204);
    expect((await handleStatsRequest(post(), deps)).status).toBe(429);
    expect(keys).toEqual(["192.0.2.1", "192.0.2.1"]);
    expect(calls).toHaveLength(1);

    const broken = setup({
      limiter: { limit: () => Promise.reject(new Error("down")) },
    });
    expect((await handleStatsRequest(post(), broken.deps)).status).toBe(204);
    expect(broken.calls).toHaveLength(1);
  });

  it.each([{ country: "DE" }, { country: "NO" }, { country: "XX" }, {}])(
    "EU・EEA と国の分からない接続 (%j) は数えない (ADR 0815 決定 1)",
    async (geo) => {
      const { deps, calls } = setup();
      const response = await handleStatsRequest(post(), deps, geo);
      expect(response.status).toBe(204);
      expect(calls).toEqual([]);
    }
  );

  it("数え損ねたら中身を出さずに 503", async () => {
    const { deps } = setup({
      tally: () => Promise.reject(new Error("secret")),
    });
    const response = await handleStatsRequest(post(), deps);
    expect(response.status).toBe(503);
    expect(await response.text()).toBe("");
  });
});

describe("readAccepting", () => {
  it.each([
    ["true", true],
    [" true ", true],
    ["false", false],
    ["TRUE", false],
    ["1", false],
    ["", false],
    [undefined, false],
  ])("%s は %s", (value, expected) => {
    expect(readAccepting(value)).toBe(expected);
  });
});
