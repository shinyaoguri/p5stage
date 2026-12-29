/**
 * 一般公開の範囲 (#1168)。本番に置くのは「スケッチを書いて共有する」部分だけで、ほかは Beta に置く。
 *
 * 今の段階 (`lib/release/stages.ts`) のままで見る。機能ごとの段階の動きは、それぞれの試験が見る。
 */

import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

import { FAKE_VIEWER } from "./fake-github/viewer";
import {
  login,
  openEditor,
  openShareMenu,
  saveNewSketch,
  typeIntoEditor,
} from "./helpers";
import { CAST_ORIGIN, WEB_ORIGIN } from "./origins";
import { exhibition } from "./stage-example";

const PRODUCTION = {
  "X-Test-Environment": "production",
  "X-Test-English": "production",
};
const BETA = { ...PRODUCTION, "X-Test-Environment": "beta" };
const ONLY_IN_BETA =
  'a[href*="/studios"], a[href*="/stages"], a[href*="sort=live"], a[href*="/collections"]';

test("本番では、書いて共有する画面だけに入口があり、共有キャッシュにも載る", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders(PRODUCTION);
  for (const path of ["/", "/explore", `/@${FAKE_VIEWER.login}`]) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(200);
    expect(response?.headers()["cache-control"], path).toContain("public");
    await expect(page.locator(ONLY_IN_BETA), path).toHaveCount(0);
  }
  await page.goto("/");
  await expect(page.locator(".site-nav a[href='/explore']")).toHaveCount(1);
  await expect(page.locator('meta[name="description"]')).not.toHaveAttribute(
    "content",
    /watch/
  );
  const guide = await (await page.request.get("/llms.txt")).text();
  expect(guide).not.toMatch(/studio|live/i);

  await page.setExtraHTTPHeaders(BETA);
  await page.goto("/");
  for (const path of ["/stages", "/explore/studios"])
    await expect(page.locator(`.site-nav a[href='${path}']`)).toHaveCount(1);
});

test("本番に無い画面の URL は、あるかどうかを言わずに Beta の同じ画面へ案内する", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders(PRODUCTION);
  const open = page.locator("#open-beta");
  for (const path of [
    "/studios",
    "/explore/studios",
    "/studios/AAAAAAAAAAAAAAAA",
    "/studios/AAAAAAAAAAAAAAAA/join/token",
    "/stages?owner=someone",
    "/ja/stages/AAAAAAAAAAAAAAAA",
    `/ja/@${FAKE_VIEWER.login}/collections`,
    "/following",
  ]) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(404);
    expect(response?.headers()["cache-control"], path).toContain("no-store");
    await expect(open, path).toHaveAttribute(
      "href",
      "https://beta.p5stage.org" + path
    );
  }
  await page.goto("/ja/studios");
  await expect(
    page.getByRole("heading", { name: "この機能は Beta で使えます" })
  ).toBeVisible();

  // ふつうの 404 には出さない。
  expect((await page.goto("/no-such-page"))?.status()).toBe(404);
  await expect(open).toHaveCount(0);

  expect((await page.goto(`${CAST_ORIGIN}/?stage=x`))?.status()).toBe(403);
  await expect(page.locator("#cast-closed a")).toHaveAttribute(
    "href",
    "https://cast-beta.p5stage.org/?stage=x"
  );
});

test("本番のエディタには、ライブとスタジオの操作が無く、書いて共有できる", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ "X-Test-Environment": "production" });
  await openEditor(page);
  await login(page);
  await typeIntoEditor(
    page,
    "function setup(){ createCanvas(80,80); background(30); noLoop(); }"
  );
  const id = await saveNewSketch(page, "本番で書いて共有する", "public");
  await openShareMenu(page);
  await expect(page.locator("#share-copy-url")).toBeVisible();
  for (const item of ["#share-live", "#share-live-status", "#studio-submit"])
    await expect(page.locator(item), item).toBeHidden();
  expect((await page.goto(`/s/${id}`))?.status()).toBe(200);
});

test("本番でも、自分のステージは開いて取り出せる", async ({ page }) => {
  await openEditor(page);
  await login(page);
  const created = await page.request.post("/api/stages", {
    headers: { Origin: WEB_ORIGIN },
    data: {
      name: `取り出す会場 ${randomUUID().slice(0, 8)}`,
      visibility: "public",
      scene: exhibition,
    },
  });
  const { id } = (await created.json()) as { id: string };
  await page.setExtraHTTPHeaders({ "X-Test-Environment": "production" });
  expect((await page.goto(`/stages/${id}`))?.status()).toBe(200);
  await expect(page.getByText("模型の設定（JSON）")).toBeVisible();
  expect((await page.goto(`/stages/${id}/edit`))?.status()).toBe(403);
  await expect(page.getByRole("link", { name: "Beta で開く" })).toHaveAttribute(
    "href",
    `https://beta.p5stage.org/stages/${id}/edit`
  );
});

test("Dev の開発者には、お知らせとフォロー中の画面が出る", async ({ page }) => {
  await openEditor(page);
  await login(page);
  await page.setExtraHTTPHeaders({ "X-Test-Environment": "dev" });
  expect((await page.goto("/following"))?.status()).toBe(200);
  await expect(page.locator("#site-account")).not.toHaveAttribute(
    "data-hide-notices"
  );
});
