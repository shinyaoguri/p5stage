/**
 * ヘルスチェック (#319 / ADR 0049)。外形監視が叩く `/api/health` が、本物の配線
 * (D1・R2・Durable Object) を通って 200 を返すことを確かめる。判定そのもの
 * (1 つでも落ちたら 503) は `apps/web/test/health-checks.test.ts` が見る。
 */

import { expect, test } from "@playwright/test";

import { WEB_ORIGIN } from "./origins";

test("依存に届けば 200 で、どの依存も通っている", async ({ request }) => {
  const response = await request.get(`${WEB_ORIGIN}/api/health`);
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toBe("no-store");
  expect(await response.json()).toMatchObject({
    status: "ok",
    checks: { d1: true, content: true, blobs: true, live: true },
  });
});
