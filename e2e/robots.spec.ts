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
