/**
 * 作品のフィード `/explore` (Phase 5 / #204)。公開作品の新着ギャラリー。
 *
 * 当初はトップページがこの一覧だった (#204 でトップを紹介ページにして、一覧を
 * ここへ移した)。ここで確かめるのは**未ログインで作品を発見できること**と、
 * 一覧の選定 — 出るのは「開けば中身が出る公開作品」だけで、限定公開・未保存・
 * 削除済みは公開範囲や状態を理由に落ちること (`listPublicSketches`)。
 *
 * 作品は種 (e2e/seed.sql) だけで足りる。出ない側の種の時刻も今にしてあるので、
 * 「LIMIT の外に落ちたから出なかった」という偽陰性はない。
 *
 * ページ送りは `paging.spec.ts` が見る。
 */

import { expect, test } from "@playwright/test";

/** 種として置いてある作品 (e2e/seed.sql)。 */
const PUBLIC_TITLE = "E2E 公開スケッチ";
const PUBLIC_ID = "E2EPublicSketch0";
const AUTHOR = "e2e-author";

/** 種のサムネイルが指す版 (e2e/seed.sql の `thumbnail_revision`)。 */
const SEED_REVISION = "e2e1111111111111111111111111111111111111";

test.describe("フィード (/explore)", () => {
  test("未ログインで公開作品が新着に並び、カードから作品ページへ行ける", async ({
    page,
  }) => {
    await page.goto("/explore");

    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "新着の作品"
    );

    const card = page.getByRole("link", { name: PUBLIC_TITLE });
    await expect(card).toBeVisible();
    await expect(card).toContainText(AUTHOR);

    await card.click();

    await expect(page).toHaveURL(`/@${AUTHOR}/${PUBLIC_ID}`);
    await expect(page.locator("h1")).toHaveText(PUBLIC_TITLE);
  });

  test("限定公開・未保存・削除済みの作品は並ばない", async ({ page }) => {
    await page.goto("/explore");

    // 一覧が空だから無い、と区別する。公開の種が出た上で他が無いことを見る。
    await expect(page.getByText(PUBLIC_TITLE)).toBeVisible();

    await expect(page.getByText("E2E 限定公開スケッチ")).toHaveCount(0);
    await expect(page.getByText("E2E 未保存スケッチ")).toHaveCount(0);
    await expect(page.getByText("E2E 凍結スケッチ")).toHaveCount(0);
  });

  test("カードに配信ホストからのサムネイルが出る", async ({ page }) => {
    await page.goto("/explore");

    const thumb = page
      .getByRole("link", { name: PUBLIC_TITLE })
      .locator("img.thumb");

    // `/t/` は配信ホストからしか出ない (ADR 0014) ので、src は絶対 URL になる。
    await expect(thumb).toHaveAttribute(
      "src",
      new RegExp(
        `^http.+/t/e2e10000000000000000000000000001/${SEED_REVISION}\\.png$`
      )
    );
    // 属性が正しいだけでなく、実際に画像が返って描画されること (種は 1x1 の PNG)。
    await expect
      .poll(() => thumb.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);
  });

  test("「スケッチを作る」がエディタへ向く", async ({ page }) => {
    await page.goto("/explore");

    // ヘッダーの作るボタン。フッター (#287) にも同じ名前のリンクがあるので絞る。
    await expect(
      page
        .locator("header.site-header")
        .getByRole("link", { name: "スケッチを作る" })
    ).toHaveAttribute("href", "/edit");
  });

  test("公開作品しか出さないので共有キャッシュに載せ、正典 URL を申告する", async ({
    page,
  }) => {
    const response = await page.goto("/explore");

    expect(response?.headers()["cache-control"]).toBe(
      "public, max-age=0, s-maxage=60"
    );
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      /\/explore$/
    );
    // 1 ページ目は検索エンジンに並べてよい (続きのページだけ noindex)。
    await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
  });
});

test.describe("フィードの並びとタグのチップ (UI 刷新 U-4)", () => {
  /** 種の群れ 30 件に付けたタグ (e2e/seed.sql)。いちばん多く使われている。 */
  const CROWD_TAG = "e2e-群れのタグ";
  /** 限定公開の種にだけ付いたタグ。 */
  const UNLISTED_ONLY_TAG = "e2e-限定だけのタグ";

  test("並びは新着・ライブの 2 つで、今の並びに印が付く", async ({ page }) => {
    await page.goto("/explore");

    const sorts = page.getByRole("navigation", { name: "並び" });
    await expect(sorts.getByRole("link")).toHaveText(["新着", "ライブ"]);
    await expect(sorts.getByRole("link", { name: "新着" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    await expect(sorts.getByRole("link", { name: "ライブ" })).toHaveAttribute(
      "href",
      "/explore?sort=live"
    );
  });

  // 人気順は取り除いた (ADR 0051)。共有・ブックマークされた古いリンクは 404 で切らず、
  // カーソルの有無に依らず新着の 1 ページ目へ逃がす。
  test("取り除いた人気順の古い URL は新着へ 301 で逃がす", async ({ page }) => {
    for (const query of [
      "?sort=trending",
      "?sort=trending&before=E2ECrowd00000024",
    ]) {
      const response = await page.request.get(`/explore${query}`, {
        maxRedirects: 0,
      });
      expect(response.status(), query).toBe(301);
      // 宛先は新着の 1 ページ目 (カーソルを持ち越さない)。
      const location = new URL(
        response.headers()["location"] ?? "",
        // 相対で返っても絶対で返っても、パスとクエリだけを比べる。
        "http://base.invalid"
      );
      expect(location.pathname + location.search, query).toBe("/explore");
    }

    await page.goto("/explore?sort=trending");
    await expect(page).toHaveURL(/\/explore$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "新着の作品" })
    ).toBeVisible();
  });

  test("ライブの並びは公開作品の一覧として共有キャッシュに載り、続きのページは 404", async ({
    page,
  }) => {
    const response = await page.goto("/explore?sort=live");
    expect(response?.status()).toBe(200);
    expect(response?.headers()["cache-control"]).toBe(
      "public, max-age=0, s-maxage=60"
    );
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      /\/explore\?sort=live$/
    );

    // ページ送りは無い。カーソルを付けた URL に 1 ページ目と同じ中身を返さない。
    for (const query of [
      "?sort=live&before=E2ECrowd00000024",
      `?sort=live&before=1700000000000.E2ECrowd00000024`,
      "?sort=live&before=",
    ]) {
      const paged = await page.request.get(`/explore${query}`);
      expect(paged.status(), query).toBe(404);
      expect(paged.headers()["cache-control"], query).toBe("no-store");
    }
  });

  test("よく使われているタグがチップに並び、押すとタグ別の一覧へ進む", async ({
    page,
  }) => {
    await page.goto("/explore");

    const chips = page.getByRole("navigation", { name: "タグで絞り込む" });
    const links = chips.getByRole("link");
    // 先頭は「すべて」(今いる場所)、続いて使われている多い順。
    await expect(links.first()).toHaveText("すべて");
    await expect(links.first()).toHaveAttribute("aria-current", "page");
    await expect(links.nth(1)).toHaveText(`#${CROWD_TAG}`);
    // 限定公開にだけ付いたタグは並ばない (押した先が空になり、存在も漏らす)。
    await expect(chips.getByText(UNLISTED_ONLY_TAG)).toHaveCount(0);

    await links.nth(1).click();

    await expect(page).toHaveURL(`/tags/${encodeURIComponent(CROWD_TAG)}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(CROWD_TAG);
    // タグ別の一覧でも同じ行が出て、今のタグに印が付く。「すべて」でフィードへ戻れる。
    const here = page.getByRole("navigation", { name: "タグで絞り込む" });
    await expect(
      here.getByRole("link", { name: `#${CROWD_TAG}` })
    ).toHaveAttribute("aria-current", "page");
    await expect(here.getByRole("link", { name: "すべて" })).toHaveAttribute(
      "href",
      "/explore"
    );
    await expect(page.getByRole("link", { name: "E2E 群れ 01" })).toBeVisible();
  });

  test("ライブの並びの「すべて」は並びを変えない", async ({ page }) => {
    await page.goto("/explore?sort=live");

    await expect(
      page
        .getByRole("navigation", { name: "タグで絞り込む" })
        .getByRole("link", { name: "すべて" })
    ).toHaveAttribute("href", "/explore?sort=live");
  });

  test("上位に無いタグの一覧でも、そのタグがチップの行に出て印が付く", async ({
    page,
  }) => {
    const tag = "e2e-まだ誰も付けていない";
    await page.goto(`/tags/${encodeURIComponent(tag)}`);

    await expect(
      page
        .getByRole("navigation", { name: "タグで絞り込む" })
        .getByRole("link", { name: `#${tag}` })
    ).toHaveAttribute("aria-current", "page");
  });
});
