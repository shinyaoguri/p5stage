/**
 * サイト共通のヘッダー (UI 刷新 U-1 / #163)。
 *
 * ここで確かめるのは 3 つ。一覧と作品ページの**どこからでも同じ道具に届く**こと
 * (戻る・探す・作る)、エディタには載らないこと、そしてログイン欄が**キャッシュに
 * 載る HTML の外で**閲覧者ごとに描かれること — 未ログインなら同意を挟む
 * ログインの入口、ログイン中なら自分のページとログアウト。
 */

import { expect, test, type Page } from "@playwright/test";

import { completeLogin } from "./helpers";

/** 種として置いてある作品と作者 (e2e/seed.sql)。 */
const PUBLIC_TITLE = "E2E 公開スケッチ";
const SKETCH_PATH = "/@e2e-author/E2EPublicSketch0";

/** ログインする利用者 (e2e/fake-github/viewer.ts)。 */
const VIEWER = "e2e-user";

/** ヘッダーを持つページ。 */
const PAGES_WITH_HEADER = [
  "/",
  "/explore",
  "/search?q=" + encodeURIComponent("公開スケッチ"),
  "/@e2e-author",
  "/tags/e2e-tag",
  SKETCH_PATH,
];

function siteHeader(page: Page) {
  return page.locator("header.site-header");
}

/** ログイン欄が状態を引き終えるまで待つ。 */
async function accountReady(page: Page): Promise<void> {
  await expect(page.locator("#site-account[data-ready='true']")).toBeAttached();
}

test.describe("サイト共通のヘッダー", () => {
  for (const path of PAGES_WITH_HEADER) {
    test(`${path} にロゴ・作品を見る・検索・作るが並ぶ`, async ({ page }) => {
      await page.goto(path);

      const header = siteHeader(page);
      await expect(
        header.getByRole("link", { name: "p5stage" })
      ).toHaveAttribute("href", "/");
      // フィードへの道 (#204)。トップが紹介ページになったので、一覧へはここから行く。
      await expect(
        header.getByRole("link", { name: "作品を見る", exact: true })
      ).toHaveAttribute("href", "/explore");
      await expect(header.getByRole("searchbox")).toBeVisible();
      await expect(
        header.getByRole("link", { name: "スケッチを作る" })
      ).toHaveAttribute("href", "/edit");
      // 検索欄はページに 1 つだけ (本文に残っていると id も役割も重なる)。
      await expect(page.getByRole("searchbox")).toHaveCount(1);
    });
  }

  test("「作品を見る」でフィードへ行け、そこでは現在地の印が付く", async ({
    page,
  }) => {
    await page.goto(SKETCH_PATH);

    const explore = siteHeader(page).getByRole("link", {
      name: "作品を見る",
      exact: true,
    });
    await expect(explore).not.toHaveAttribute("aria-current", "page");

    await explore.click();

    await expect(page).toHaveURL("/explore");
    await expect(
      siteHeader(page).getByRole("link", { name: "作品を見る", exact: true })
    ).toHaveAttribute("aria-current", "page");
  });

  test("狭い画面では 2 段に折り返し、横にはみ出さない", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/explore");
    // いちばん幅を取るのは、ログインのボタンが描かれた後。
    await accountReady(page);

    const header = siteHeader(page);
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth
    );
    expect(overflow).toBeLessThanOrEqual(0);

    // 1 段目はロゴと「作る」、2 段目は「作品を見る」と検索欄。
    const top = async (name: "logo" | "create" | "explore" | "search") => {
      const target = {
        logo: header.getByRole("link", { name: "p5stage" }),
        create: header.getByRole("link", { name: "スケッチを作る" }),
        explore: header.getByRole("link", { name: "作品を見る", exact: true }),
        search: header.getByRole("searchbox"),
      }[name];
      const box = await target.boundingBox();
      if (box === null) throw new Error(`${name} が画面に出ていません`);
      return box.y + box.height / 2;
    };
    const firstRow = await top("logo");
    const secondRow = await top("search");
    expect(secondRow).toBeGreaterThan(firstRow + 20);
    expect(Math.abs((await top("create")) - firstRow)).toBeLessThan(12);
    expect(Math.abs((await top("explore")) - secondRow)).toBeLessThan(12);
  });

  // 1 段のまま検索欄が細くなる帯を作らない (#231)。タブレットの縦持ち (768〜834px) は
  // 2 段で検索欄を広く取り、1 段に戻すのは横に余裕のある幅から。
  for (const { width, rows, minSearch } of [
    { width: 820, rows: 2, minSearch: 400 },
    { width: 1024, rows: 1, minSearch: 300 },
  ]) {
    test(`${width}px では ${rows} 段で、検索欄が ${minSearch}px 以上ある`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/explore");
      // いちばん幅を取るのは、ログインのボタンが描かれた後。
      await accountReady(page);

      const header = siteHeader(page);
      const logo = await header
        .getByRole("link", { name: "p5stage" })
        .boundingBox();
      const search = await header.getByRole("searchbox").boundingBox();
      if (logo === null || search === null) {
        throw new Error("ロゴか検索欄が画面に出ていません");
      }
      const middle = (box: { y: number; height: number }) =>
        box.y + box.height / 2;
      if (rows === 1) {
        expect(Math.abs(middle(search) - middle(logo))).toBeLessThan(12);
      } else {
        expect(middle(search)).toBeGreaterThan(middle(logo) + 20);
      }
      expect(search.width).toBeGreaterThanOrEqual(minSearch);
    });
  }

  test("エディタには載らない (自分の操作系を持つ)", async ({ page }) => {
    await page.goto("/edit");
    await expect(page.locator("#editor")).toBeVisible();
    await expect(siteHeader(page)).toHaveCount(0);
  });

  test("作品ページのヘッダーから検索できる", async ({ page }) => {
    await page.goto(SKETCH_PATH);

    await siteHeader(page).getByRole("searchbox").fill("公開スケッチ");
    await siteHeader(page).getByRole("button", { name: "検索" }).click();

    await expect(page).toHaveURL(
      `/search?q=${encodeURIComponent("公開スケッチ")}`
    );
    // 打った語はヘッダーの検索欄に残る。
    await expect(siteHeader(page).getByRole("searchbox")).toHaveValue(
      "公開スケッチ"
    );
    await expect(page.getByRole("link", { name: PUBLIC_TITLE })).toBeVisible();
  });

  test("未ログインなら、ログインは同意を挟んでから認可へ進む", async ({
    page,
  }) => {
    await page.goto("/");
    await accountReady(page);

    await siteHeader(page).getByRole("button", { name: "ログイン" }).click();

    // 要件 3.6: エディタから入るときと同じ説明を出す。
    const consent = page.locator("#login-consent");
    await expect(consent).toBeVisible();
    await expect(consent).toContainText("全 Gist");
    await expect(consent).toContainText("p5stage で作成した Gist だけ");
    // 戻り先として今のページ (/) を next に載せる。
    await expect(consent.locator("a.account-consent-proceed")).toHaveAttribute(
      "href",
      "/api/auth/login?next=%2F"
    );
  });

  test("ログイン中は自分のページとログアウトが出て、ログアウトできる", async ({
    page,
  }) => {
    await page.goto("/");
    await accountReady(page);
    await siteHeader(page).getByRole("button", { name: "ログイン" }).click();
    // 利用規約に未同意なら同意の画面を挟む (#290)。
    await completeLogin(page, () =>
      page.locator("#login-consent .account-consent-proceed").click()
    );

    // 認可から戻る先はログインを始めたページ (next)。そのままヘッダーを見る。
    await expect(page).toHaveURL(/\/$/);
    await accountReady(page);

    const toggle = siteHeader(page).getByRole("button", {
      name: `アカウントのメニュー (${VIEWER})`,
    });
    await toggle.click();

    const mine = siteHeader(page).getByRole("link", { name: "自分のページ" });
    await expect(mine).toHaveAttribute("href", `/@${VIEWER}`);
    // 同じタブで開く (外へ出る道ではない)。
    await expect(mine).not.toHaveAttribute("target", "_blank");

    await siteHeader(page).getByRole("button", { name: "ログアウト" }).click();
    await expect(
      siteHeader(page).getByRole("button", { name: "ログイン" })
    ).toBeVisible();
  });
});
