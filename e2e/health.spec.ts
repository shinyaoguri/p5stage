/**
 * ヘルスチェック (#319 / ADR 0050)。外形監視が叩く `/api/health` が、本物の配線
 * (D1・R2・Durable Object) を通って 200 を返すことを確かめる。判定そのもの
 * (1 つでも落ちたら 503) は `apps/web/test/health-checks.test.ts` が見る。
 */

import { expect, test } from "@playwright/test";

import { CAST_ORIGIN, PREVIEW_ORIGIN, WEB_ORIGIN } from "./origins";

test("依存に届けば 200 で、どの依存も通っている", async ({ request }) => {
  const response = await request.get(`${WEB_ORIGIN}/api/health`);
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toBe("no-store");
  expect(await response.json()).toMatchObject({
    status: "ok",
    checks: { d1: true, content: true, blobs: true, live: true },
  });
});

/**
 * 外形監視 (shinyaoguri/p5stage-status の `.upptimerc.yml`) は、応答の本文に次の文字列が
 * 無いと、200 で開けていても障害と記録する。**ここを書き換えるときは監視の設定も直す。**
 * 監視が見るのは本番なので、新旧どちらの版にもある文字列へ先に移してから古い方を消す。
 */
for (const { name, url, marker } of [
  {
    name: "トップ",
    url: `${WEB_ORIGIN}/`,
    marker: `rel="canonical" href="${WEB_ORIGIN}/"`,
  },
  { name: "エディタ", url: `${WEB_ORIGIN}/edit`, marker: 'id="editor"' },
  { name: "cast", url: `${CAST_ORIGIN}/`, marker: 'id="cast-home"' },
  {
    name: "実行環境",
    url: `${PREVIEW_ORIGIN}/runner/`,
    marker: `name="p5stage-web-origin" content="${WEB_ORIGIN}"`,
  },
  {
    name: "ファイル配信 (Service Worker)",
    url: `${PREVIEW_ORIGIN}/runner/sw.js`,
    marker: "skipWaiting",
  },
]) {
  test(`外形監視の目印がある: ${name}`, async ({ request }) => {
    const response = await request.get(url);
    expect(response.status()).toBe(200);
    expect(await response.text()).toContain(marker);
  });
}
