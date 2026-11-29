/**
 * 管理画面 (#166 / ADR 0025)。
 *
 * 管理者はログインする偽の利用者にしてある (`ADMIN_GITHUB_IDS` — playwright.config.ts)。
 * 見るのは 3 つ。
 *
 * 1. **管理者でなければ 404** — 「ここに何かある」と教えない
 * 2. 管理者には D1 の数字が出る (保存した分が「保存の時間帯」に数えられる)
 * 3. 日次の Cron が当日 (JST) の行を書き、同じ日に何度起こしても行が増えない
 *
 * ログインした非管理者の 404 はここでは踏めない (偽 GitHub がログインさせるのは
 * 1 人だけ)。許可リストに載っていない ID を断ることは単体テスト
 * (`apps/web/test/admin.test.ts`) が見る。
 *
 * E2E の D1 は他の spec と共有で、並行して作品が増える。数は**下限**で確かめる。
 */

import { expect, test, type Page } from "@playwright/test";

import { login, openEditor, saveNewSketch } from "./helpers";
import { WEB_ORIGIN } from "./origins";

/** 今日の JST の日付 (`daily_stats` のキー)。 */
function jstToday(): string {
  return new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** タイルの値 (数字の部分) を読む。 */
async function tileNumber(page: Page, metric: string): Promise<number> {
  const text = await page
    .locator(`.tile[data-metric='${metric}'] .value`)
    .innerText();
  return Number(text.replace(/[^0-9]/g, ""));
}

/** 曜日 × 時の表の合計。 */
async function activityTotal(page: Page): Promise<number> {
  const cells = await page.locator("#activity tbody td").allInnerTexts();
  return cells.reduce((sum, text) => sum + (Number(text) || 0), 0);
}

test("未ログインでは 404 で、エッジにも載せない", async ({ request }) => {
  const response = await request.get(`${WEB_ORIGIN}/admin`);
  expect(response.status()).toBe(404);
  expect(response.headers()["cache-control"]).toBe("no-store");
  // 管理画面の存在を匂わせない — 本文は**存在しない URL と同じ**
  // (Astro の既定の 404 ページ。違うのは表示されるパスだけ)。
  const missing = await request.get(`${WEB_ORIGIN}/no-such-page`);
  expect(missing.status()).toBe(404);
  expect(await response.text()).toBe(
    (await missing.text()).replaceAll("/no-such-page", "/admin")
  );
});

test("管理者には D1 の数字が出る", async ({ page }) => {
  await openEditor(page);
  await login(page);
  await saveNewSketch(page, "管理画面で数える", "public");

  const response = await page.goto("/admin");
  expect(response?.status()).toBe(200);
  expect(response?.headers()["cache-control"]).toBe("no-store");

  // 種の作者と、いまログインした人。
  expect(await tileNumber(page, "users")).toBeGreaterThanOrEqual(2);
  // いま保存した人が直近 7 日の作者に入る。
  expect(await tileNumber(page, "active")).toBeGreaterThanOrEqual(1);
  expect(await tileNumber(page, "sketches")).toBeGreaterThanOrEqual(1);
  // いまの保存が版の写しとして数えられている。
  expect(await activityTotal(page)).toBeGreaterThanOrEqual(1);

  // 表は 7 曜日 × 24 時。
  await expect(page.locator("#activity tbody tr")).toHaveCount(7);
  await expect(
    page.locator("#activity tbody tr").first().locator("td")
  ).toHaveCount(24);
});

test("日次の Cron が当日の行を 1 つだけ書く", async ({ page }) => {
  // 1 回目で行ができ、2 回目は同じ行を上書きする (ON CONFLICT)。
  for (let i = 0; i < 2; i++) {
    const scheduled = await page.request.get(`${WEB_ORIGIN}/__scheduled`);
    expect(scheduled.status()).toBe(200);
  }

  await openEditor(page);
  await login(page);
  await page.goto("/admin");

  const today = page.locator("#daily tbody th", { hasText: jstToday() });
  await expect(today).toHaveCount(1);
});
