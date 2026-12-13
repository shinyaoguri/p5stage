/**
 * 配信中の版 (#843 / ADR 0128)。開いている画面が本番の更新に気付くための `/api/revision` が、
 * テスト対象のビルドに渡した `GITHUB_SHA` (フッターと同じ値 — ADR 0125) を返し、共有キャッシュに
 * 載る形で答えることを確かめる。照合の判断は `apps/web/test/revision-check.test.ts` が見る。
 */

import { expect, test } from "@playwright/test";

import { WEB_ORIGIN } from "./origins";

test("ビルドの版を公開のキャッシュ付きで返す", async ({ request }) => {
  const response = await request.get(`${WEB_ORIGIN}/api/revision`);
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toBe("public, max-age=60");
  const sha = process.env.GITHUB_SHA;
  expect(await response.json()).toEqual({
    sha: sha && /^[0-9a-f]{40}$/.test(sha) ? sha : null,
  });
});
