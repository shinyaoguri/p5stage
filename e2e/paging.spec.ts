/**
 * 一覧のページ送り (UI 刷新 U-1 / #163)。
 *
 * ここで確かめるのは 3 つ。**JS が無くても「もっと見る」のリンクで 25 件目より
 * 後へ進める**こと、JS があればスクロールだけで続きが足されること、そして形の
 * 違うカーソルを D1 まで持って行かないこと。
 *
 * 見るのは群れの作者 (`e2e-crowd` — e2e/seed.sql) のページ。公開作品をちょうど
 * 30 件持ち、並行する spec が作品を増やすのは別の人なので、件数が実行ごとに
 * 変わらない。
 *
 * フィード (`/explore` — #204 でトップから移した) でも同じ仕組みが働くことを見る。
 * こちらは並行する spec の保存で件数が動くので、**1 ページ目が 24 件で切れて
 * 続きへ進める**ことだけを確かめ、境目の顔ぶれは群れのページに任せる。
 */

import { expect, test, type Page } from "@playwright/test";

import { sketchRunOrigin } from "./sketch-origins";

const CROWD_PATH = "/@e2e-crowd";
const CROWD_SIZE = 30;
const PAGE_SIZE = 24;
const EXPLORE_PATH = "/explore";

function cards(page: Page) {
  return page.locator("[data-infinite-items] > li");
}

function moreLink(page: Page) {
  return page.getByRole("link", { name: "もっと見る" });
}

test.describe("JS が無いとき", () => {
  test.use({ javaScriptEnabled: false });

  test("「もっと見る」で続きのページへ進み、最後のページには出ない", async ({
    page,
  }) => {
    await page.goto(CROWD_PATH);

    await expect(cards(page)).toHaveCount(PAGE_SIZE);
    // 並びは新しい順。群れは番号の小さい方が新しい (e2e/seed.sql)。
    await expect(cards(page).first()).toContainText("E2E 群れ 01");
    await expect(cards(page).last()).toContainText("E2E 群れ 24");

    await moreLink(page).click();

    await expect(page).toHaveURL(/\/@e2e-crowd\?before=\d+\.E2ECrowd00000024$/);
    await expect(cards(page)).toHaveCount(CROWD_SIZE - PAGE_SIZE);
    // ページの境目で抜けも重なりも無い。
    await expect(cards(page).first()).toContainText("E2E 群れ 25");
    await expect(cards(page).last()).toContainText("E2E 群れ 30");
    await expect(moreLink(page)).toHaveCount(0);

    // 続きのページは検索エンジンに並べない。
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      /noindex/
    );
  });

  test("フィード (/explore) でも「もっと見る」で続きのページへ進める", async ({
    page,
  }) => {
    await page.goto(EXPLORE_PATH);

    // 公開作品は群れだけで 30 件あるので、1 ページ目は必ず 24 件で切れる。
    await expect(cards(page)).toHaveCount(PAGE_SIZE);

    await moreLink(page).click();

    // 続きも同じパスの上 (トップへ戻らない)。カーソルは最後に並んだ作品。
    await expect(page).toHaveURL(/\/explore\?before=\d+\.[A-Za-z0-9_-]{16}$/);
    await expect(cards(page).first()).toBeVisible();
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      /noindex/
    );
  });
});

test.describe("JS があるとき", () => {
  // 一覧はぎっしり並ぶ (#417) ので、初期値 (小) では 1 ページ目が 1 画面に収まり、
  // 「もっと見る」が最初から見えて先に読み込まれてしまう。大きさを大にして、
  // 一覧を画面より長くしてからスクロールする。
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("p5stage:sketch-grid-size", "l");
    });
  });

  test("スクロールで足した作品も別オリジンでホバー再生できる", async ({
    page,
  }) => {
    // 群れの作品は通常は中身がない。最後の 1 件だけ固定のテスト作品を返す。
    const id = "E2ECrowd00000030";
    await page.route(`**/api/sketches/${id}/revisions/*`, (route) =>
      route.fulfill({ json: { files: { "index.html": "<canvas></canvas>" } } })
    );
    await page.goto(CROWD_PATH);
    await expect(cards(page)).toHaveCount(PAGE_SIZE);

    await moreLink(page).scrollIntoViewIfNeeded();

    await expect(cards(page)).toHaveCount(CROWD_SIZE);
    await expect(cards(page).last()).toContainText("E2E 群れ 30");
    const last = cards(page).last().locator("a.card");
    await last.hover();
    await expect(last.locator(".card-hover-frame")).toBeVisible();
    await expect(last).toHaveAttribute("data-play", "playing");
    await expect(last.locator(".card-stage iframe")).toHaveAttribute(
      "src",
      `${await sketchRunOrigin(id)}/runner/`
    );
    await expect(page.locator(".grid-crosses")).toHaveCount(0);
    // 最後まで読んだらリンクの欄ごと外す。URL は動かない。
    await expect(moreLink(page)).toHaveCount(0);
    await expect(page).toHaveURL(CROWD_PATH);
  });

  test("フィード (/explore) でもスクロールするだけで続きが足される", async ({
    page,
  }) => {
    await page.goto(EXPLORE_PATH);
    await expect(cards(page)).toHaveCount(PAGE_SIZE);

    await moreLink(page).scrollIntoViewIfNeeded();

    await expect.poll(() => cards(page).count()).toBeGreaterThan(PAGE_SIZE);
    // URL は動かない (足すだけで、ページは移らない)。
    await expect(page).toHaveURL(EXPLORE_PATH);
  });
});

/**
 * 続きのページが空のとき (#226)。
 *
 * 「もっと見る」は続きがあるときだけ出るので普段は踏まないが、最後の 1 件が
 * 消えた直後などに着く。作品が 1 件以上ある一覧の続きで「まだありません」と
 * 言うのは事実と違うので、続きが無いことと 1 ページ目への道を出す。
 *
 * 時刻 0・いちばん小さい ID (`-` は base64url でいちばん前の字) のカーソルは
 * 形が正しく、その後ろに並ぶ作品は無いので必ず空になる。時刻 0 の種があるので、
 * ID の側も最小にしておかないと同じ時刻の種が後ろに残る。
 */
test.describe("続きのページが空のとき", () => {
  const EMPTY_CURSOR = "0.----------------";
  const SEARCH = "/search?q=" + encodeURIComponent("公開スケッチ");

  for (const { path, first } of [
    { path: `${EXPLORE_PATH}?before=${EMPTY_CURSOR}`, first: EXPLORE_PATH },
    { path: `${CROWD_PATH}?before=${EMPTY_CURSOR}`, first: CROWD_PATH },
    {
      path: `/tags/e2e-tag?before=${EMPTY_CURSOR}`,
      first: "/tags/e2e-tag",
    },
    { path: `${SEARCH}&before=${EMPTY_CURSOR}`, first: SEARCH },
  ]) {
    test(`${path} は「まだありません」と言わず、1 ページ目へ戻れる`, async ({
      page,
    }) => {
      await page.goto(path);

      const end = page.locator("#list-end");
      await expect(end).toContainText("この先に並ぶ作品はありません");
      await expect(page.getByText("まだありません")).toHaveCount(0);
      await expect(
        end.getByRole("link", { name: "最初のページへ戻る" })
      ).toHaveAttribute("href", first);
    });
  }
});

test.describe("形の違うカーソル", () => {
  for (const path of [
    "/explore?before=abc",
    "/search?q=" + encodeURIComponent("公開スケッチ") + "&before=",
    `${CROWD_PATH}?before=1.short`,
    "/tags/e2e-tag?before=-1.E2ECrowd00000001",
  ]) {
    test(`${path} は 404 で、共有キャッシュに載せない`, async ({ request }) => {
      const response = await request.get(path);
      expect(response.status()).toBe(404);
      expect(response.headers()["cache-control"]).toBe("no-store");
    });
  }
});
