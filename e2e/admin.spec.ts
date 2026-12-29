/**
 * 管理画面 (#166 / ADR 0025)。
 *
 * 管理者はログインする偽の利用者にしてある (`ADMIN_GITHUB_IDS` — playwright.config.ts)。
 * 見るのは 4 つ。
 *
 * 1. **管理者でなければ 404** — 「ここに何かある」と教えない
 * 2. 管理者には D1 の数字が出る (保存した分が「保存の時間帯」に数えられる)
 * 3. 日次の Cron が当日 (JST) の行を書き、同じ日に何度起こしても行が増えない
 * 4. デスクトップの画面ではページが縦にスクロールしない (#200 / ADR 0034)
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

/** 曜日 × 時の表の合計 (升は数字を見せず、件数を `data-count` に持つ)。 */
async function activityTotal(page: Page): Promise<number> {
  const counts = await page
    .locator("#activity tbody td")
    .evaluateAll((cells) => cells.map((cell) => cell.dataset.count ?? "0"));
  return counts.reduce((sum, text) => sum + (Number(text) || 0), 0);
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
  // いまの保存が版のコピーとして数えられている。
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

test("デスクトップでは 1 画面に収まり、狭い画面では縦に積む", async ({
  page,
}) => {
  await openEditor(page);
  await login(page);
  await saveNewSketch(page, "1 画面に収める", "public");
  await page.request.get(`${WEB_ORIGIN}/__scheduled`);

  /** ページ全体が縦にスクロールできる量。 */
  const overflow = () =>
    page.evaluate(
      () => document.documentElement.scrollHeight - window.innerHeight
    );

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/admin");
  await expect(page.locator("#activity")).toBeVisible();
  expect(await overflow()).toBeLessThanOrEqual(0);
  // サイト共通のフッターは外してある (1 画面に収めるため — #287)。
  await expect(page.locator(".site-footer")).toHaveCount(0);
  // 4 つの面がどれも画面の中にある。
  for (const id of ["#daily-heading", "#activity", "#storage-heading"]) {
    await expect(page.locator(id)).toBeInViewport();
  }

  // 生の数字を開いても、表は自分の領域の中でスクロールし、ページは伸びない。
  await page.locator(".trend .raw summary").click();
  await expect(page.locator("#daily")).toBeVisible();
  expect(await overflow()).toBeLessThanOrEqual(0);

  // 狭い画面では今までどおり縦に積み、ページをスクロールして読む。
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/admin");
  expect(await overflow()).toBeGreaterThan(0);
});

test("配信の状況に、環境の差と次に出る変更が並ぶ (#1280)", async ({ page }) => {
  expect(
    (await page.request.get(`${WEB_ORIGIN}/admin/deployments`)).status()
  ).toBe(404);

  await openEditor(page);
  await login(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/admin");
  await page.getByRole("link", { name: "配信の状況へ" }).click();

  await expect(page.getByText("本番は Dev より 7 件うしろ")).toBeVisible();
  // 点は 1 件に 1 つで、PR へつながる。
  await expect(page.locator(".track svg a")).toHaveCount(7);
  await expect(page.locator(".track svg a").first()).toHaveAttribute(
    "href",
    "https://github.com/shinyaoguri/p5stage/pull/9001"
  );
  const next = page.locator("[data-next='production']");
  await expect(next.getByRole("listitem")).toHaveCount(5);
  await expect(
    next.getByRole("link", { name: "新機能: 全画面のボタンを足す" })
  ).toHaveAttribute("href", "https://github.com/shinyaoguri/p5stage/pull/9003");
  await expect(
    page.locator("[data-next='beta']").getByRole("listitem")
  ).toHaveCount(2);

  // 線の上の環境の名前から、それぞれのサイトを新しいタブで開く (#1602)。
  const sites = page.locator(".stop").getByRole("link");
  await expect(sites).toHaveText(["本番", "Beta", "Dev"]);
  expect(
    await sites.evaluateAll((links) =>
      links.map((link) => [
        link.getAttribute("href"),
        link.getAttribute("target"),
      ])
    )
  ).toEqual([
    ["https://p5stage.org", "_blank"],
    ["https://beta.p5stage.org", "_blank"],
    ["https://dev.p5stage.org", "_blank"],
  ]);

  // 駅の重なりに隠れず、実際に押せる。外へは出さない。
  await page
    .context()
    .route("https://beta.p5stage.org/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "Beta" })
    );
  const [opened] = await Promise.all([
    page.waitForEvent("popup"),
    sites.nth(1).click(),
  ]);
  await expect(opened).toHaveURL("https://beta.p5stage.org/");
  await opened.close();

  // デモが残っている PR だけ、行から開ける (#1614)。
  await expect(next.getByRole("link", { name: /^デモ/ })).toHaveAttribute(
    "href",
    "https://pr9005-demo.p5stage.org/_demo/login"
  );
  const open = page.locator("[data-next='dev']");
  await expect(open.getByRole("listitem")).toHaveCount(1);
  await expect(open.getByRole("link", { name: /^デモ/ })).toHaveAttribute(
    "href",
    "https://pr9008-demo.p5stage.org/_demo/login"
  );

  // 使える機能の表。版の差とは別に、段階の違いが出る (#1597)。
  const row = (name: string) =>
    page.getByRole("row", { name }).getByRole("cell");
  await expect(row("スケッチを書いて共有する")).toHaveText([
    "使える",
    "使える",
    "使える",
  ]);
  await expect(row("ステージ")).toHaveText(["使えない", "使える", "使える"]);
  await expect(row("スタジオ")).toHaveText([
    "使えない。次に使える",
    "使える",
    "使える",
  ]);
  await expect(row("ライブ")).toHaveText([
    "使えない。次の次に使える",
    "使える",
    "使える",
  ]);

  // 狭い画面では、線を縦に引き直して横にはみ出さない。
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".track")).toBeHidden();
  await expect(page.locator(".station")).toHaveText([/本番/, /Beta/, /Dev/]);
  await expect(page.locator(".station").getByRole("link")).toHaveText([
    "本番",
    "Beta",
    "Dev",
  ]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    )
  ).toBeLessThanOrEqual(0);
});
