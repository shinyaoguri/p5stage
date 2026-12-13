/**
 * `/robots.txt` の配り分け (#680 / ADR 0107)。
 *
 * 中身の意味は `packages/shared/test/robots.test.ts` が見る。ここでは、本体・アセット配信・
 * 実行オリジンのそれぞれが**どちらの中身を返すか**を、実際に配る Worker で確かめる。
 * 配信ホストは `/a/` 以外を 404 にし、実行オリジンは静的アセットを返すので、どちらも
 * 振り分けの前で答えていないと届かない。
 */

import { expect, test } from "@playwright/test";

import { closedRobotsTxt, siteRobotsTxt } from "../packages/shared/src/robots";

import { ASSETS_ORIGIN, PREVIEW_ORIGIN, WEB_ORIGIN } from "./origins";

test("学習用だけを GET と HEAD で断り、検索・利用者の依頼・robots.txt を通す", async ({
  request,
}) => {
  const path = "/@e2e-author/E2EPublicSketch0";
  const headers = {
    "User-Agent": "Mozilla/5.0 (compatible; GPTBot/1.2; +https://example.org)",
  };
  for (const url of [
    path,
    "/api/sketches/E2EPublicSketch0/head",
    ASSETS_ORIGIN + "/a/invalid/file.png",
  ]) {
    const response = await request.get(url, { headers });
    expect(response.status()).toBe(403);
    expect(response.headers()["cache-control"]).toBe("no-store");
  }
  expect((await request.head(path, { headers })).status()).toBe(403);
  expect((await request.get("/robots.txt", { headers })).status()).toBe(200);
  for (const agent of [
    "OAI-SearchBot",
    "ChatGPT-User",
    "Claude-User",
    "Claude-SearchBot",
    "Googlebot",
    "NotGPTBot",
    "Mozilla/5.0",
  ]) {
    expect(
      (
        await request.get(path, { headers: { "User-Agent": agent + "/1.0" } })
      ).status(),
      agent
    ).toBe(200);
  }
});

const CASES = [
  { name: "本体", origin: WEB_ORIGIN, body: siteRobotsTxt() },
  { name: "アセット配信", origin: ASSETS_ORIGIN, body: closedRobotsTxt() },
  { name: "実行オリジン", origin: PREVIEW_ORIGIN, body: closedRobotsTxt() },
];

for (const { name, origin, body } of CASES) {
  test(`${name}の /robots.txt`, async ({ request }) => {
    const response = await request.get(`${origin}/robots.txt`);

    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("text/plain");
    expect(await response.text()).toBe(body);
  });
}
