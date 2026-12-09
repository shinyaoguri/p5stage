/**
 * トップページ (#204 / #453)。サイトの入口。
 *
 * ここで確かめるのは 4 つ。
 *
 * 1. **未ログインで、何をする場所かが分かり、「書き始める」と「作品を見る」の
 *    両方へ 1 クリックで進める**こと (#204 の完了条件)
 * 2. ヒーローの見本が**別オリジンの iframe**で動くこと (要件 5.1)。運営の見本でも
 *    本体のオリジンでは実行しない
 * 3. 見本が迷惑にならないこと — 画面の外では止まり、動きを減らす設定では
 *    最初の 1 枚で止まる
 * 4. **誰に対しても同じページ**を共有キャッシュから配ること (#204 の決定 2)
 *
 * 作品のフィードは `/explore` へ移った。そちらは `explore.spec.ts` と
 * `paging.spec.ts` が見る。
 */

import { expect, test, type Frame, type Page } from "@playwright/test";

import { completeLogin, hasSketchCanvas } from "./helpers";
import { PREVIEW_ORIGIN } from "./origins";

/** ヒーローの見本の器。状態は `data-state` に出る (scripts/ui/hero-stage.ts)。 */
function heroStage(page: Page) {
  return page.locator("#hero-stage");
}

/** ヒーロー (説明と 2 つのボタン)。同じ名前のリンクがヘッダーにもあるので絞る。 */
function hero(page: Page) {
  return page.locator("section.hero");
}

/** 新着の棚。 */
function shelf(page: Page) {
  return page.locator("section.latest");
}

/**
 * 見本が動いているスケッチ文書。
 *
 * ランナーはダブルバッファで 2 枚のフレームを持つので、canvas のある方を選ぶ
 * (helpers.ts の `hasSketchCanvas` と同じ見方)。
 */
async function sketchFrame(page: Page): Promise<Frame> {
  await expect.poll(() => hasSketchCanvas(page)).toBe(true);
  for (const frame of page.frames()) {
    if (frame.url() !== "about:srcdoc") continue;
    if ((await frame.locator("canvas").count()) > 0) return frame;
  }
  throw new Error("見本のスケッチ文書が見つかりません");
}

/** 見本が描き続けているか (p5.js の `isLooping()`)。 */
function isLooping(frame: Frame): Promise<boolean> {
  return frame.evaluate(() =>
    (window as unknown as { isLooping(): boolean }).isLooping()
  );
}

test.describe("トップページ (紹介)", () => {
  test("未ログインで、何をする場所かと主な特徴が分かる", async ({ page }) => {
    await page.goto("/");

    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      "p5.js を書いて"
    );
    await expect(hero(page)).toContainText("共有できる場所");

    // 差別化の 3 本 (要件 1) が特徴として読める。
    const features = page.locator("section.features");
    await expect(
      features.getByRole("heading", { name: "p5stage でできること" })
    ).toBeVisible();
    await expect(features).toContainText("見ている人に届く");
    await expect(features).toContainText("GitHub Gist");
    await expect(features).toContainText("版をさかのぼれる");
  });

  test("ヒーローは明るい配色の端末でも暗い面 (トークンの暗い側) で描く", async ({
    page,
  }) => {
    // 本番ビルドは CSS の `light-dark()` を古いブラウザ向けに書き換え、色のトークンを
    // `:root` で決めてしまう。要素に `color-scheme: dark` を付けるだけでは暗い側に
    // 切り替わらない (#456 で起きた)。E2E はビルドしたものを配るので、ここで捕まえる。
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/");

    const colors = await hero(page).evaluate((section) => {
      const heading = section.querySelector("h1");
      const lead = section.querySelector(".hero-lead");
      if (heading === null || lead === null) return null;
      return {
        heading: getComputedStyle(heading).color,
        lead: getComputedStyle(lead).backgroundColor,
      };
    });
    // 暗い側の墨 (#f2f2ee) と地 (#0d0d0e)。値の正本は tokens.css。
    expect(colors).toEqual({
      heading: "rgb(242, 242, 238)",
      lead: "rgb(13, 13, 14)",
    });
  });

  test("「スケッチを書き始める」でエディタへ進める", async ({ page }) => {
    await page.goto("/");

    await hero(page)
      .getByRole("link", { name: "スケッチを書き始める" })
      .click();

    await expect(page).toHaveURL("/edit");
    await expect(page.locator("#editor")).toBeVisible();
  });

  test("「作品を見る」でフィードへ進める", async ({ page }) => {
    await page.goto("/");

    await hero(page)
      .getByRole("link", { name: "作品を見る", exact: true })
      .click();

    await expect(page).toHaveURL("/explore");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "新着の作品"
    );
  });

  test("新着の棚に公開作品が並び、見出しの横からフィードへ進める", async ({
    page,
  }) => {
    await page.goto("/");

    // 並ぶ顔ぶれは並行する spec の保存で入れ替わるので、名指しでは見ない。
    const cards = shelf(page).locator("[data-infinite-items] > li");
    await expect(cards.first()).toBeVisible();
    expect(await cards.count()).toBeLessThanOrEqual(24);
    await expect(cards.first().getByRole("link")).toHaveAttribute(
      "href",
      /^\/@[^/]+\/[A-Za-z0-9_-]{16}$/
    );
    // 選定はフィードと同じ。限定公開の種は時刻が今なので、漏れればここに出る。
    await expect(page.getByText("E2E 限定公開スケッチ")).toHaveCount(0);

    // 棚は数件を見せるだけ。続きはページ送りではなくフィードへ送る。
    await expect(shelf(page).locator("[data-infinite-next]")).toHaveCount(0);
    await expect(
      shelf(page).getByRole("link", { name: "すべての作品を見る" })
    ).toHaveAttribute("href", "/explore");
  });

  test("スマホ幅でも横にはみ出さない", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    // ヘッダーがいちばん幅を取るのは、ログインのボタンが描かれた後。
    await expect(
      page.locator("#site-account[data-ready='true']")
    ).toBeAttached();

    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth
    );
    expect(overflow).toBeLessThanOrEqual(0);
    // 狭い画面でも 2 つのボタンは最初の画面に収まる (見本より先に置く)。
    await expect(
      hero(page).getByRole("link", { name: "スケッチを書き始める" })
    ).toBeInViewport();
    await expect(
      hero(page).getByRole("link", { name: "作品を見る", exact: true })
    ).toBeInViewport();
  });
});

test.describe("ヒーローの見本スケッチ", () => {
  test("別オリジンの iframe で動く", async ({ page }) => {
    await page.goto("/");

    const frame = heroStage(page).locator("iframe.preview-frame");
    await expect(frame).toBeAttached();

    // 運営の見本でも本体のオリジンでは実行しない (要件 5.1)。
    const src = await frame.getAttribute("src");
    expect(src).not.toBeNull();
    const frameOrigin = new URL(src as string).origin;
    expect(frameOrigin).toBe(PREVIEW_ORIGIN);
    expect(frameOrigin).not.toBe(new URL(page.url()).origin);
    await expect(frame).toHaveAttribute(
      "sandbox",
      "allow-scripts allow-same-origin"
    );

    // ランナーとのハンドシェイクが通り、スケッチが canvas を描いて、描き続けている。
    await expect(heroStage(page)).toHaveAttribute("data-state", "running");
    expect(await isLooping(await sketchFrame(page))).toBe(true);
  });

  test("重ねて見せるコードは、実行しているコードそのもの", async ({ page }) => {
    await page.goto("/");

    const shown = await heroStage(page).locator("pre.hero-code").textContent();
    expect(shown).toContain("function draw()");

    // スケッチ文書に差し込まれた sketch.js を取りに行って突き合わせる
    // (blob URL はランナーと同じオリジンのスケッチ文書からなら読める)。
    const frame = await sketchFrame(page);
    const running = await frame.evaluate(async () => {
      const script = document.querySelector<HTMLScriptElement>(
        'script[src^="blob:"]'
      );
      if (script === null) return null;
      return await (await fetch(script.src)).text();
    });
    expect(running).toBe(shown);
  });

  test("画面の外へ出ると止まり、戻ると動き直す", async ({ page }) => {
    await page.goto("/");
    await expect(heroStage(page)).toHaveAttribute("data-state", "running");
    await expect.poll(() => hasSketchCanvas(page)).toBe(true);

    await page.evaluate(() => {
      window.scrollTo(0, document.documentElement.scrollHeight);
    });

    await expect(heroStage(page)).not.toBeInViewport();
    await expect(heroStage(page)).toHaveAttribute("data-state", "paused");
    // 止めるとスケッチ文書ごと空になる (タイマーも描画も残らない)。
    await expect.poll(() => hasSketchCanvas(page)).toBe(false);

    await page.evaluate(() => {
      window.scrollTo(0, 0);
    });

    await expect(heroStage(page)).toHaveAttribute("data-state", "running");
    await expect.poll(() => hasSketchCanvas(page)).toBe(true);
  });

  test("見本は操作も読み上げも受けない (眺めるだけの枠)", async ({ page }) => {
    await page.goto("/");
    await expect(heroStage(page)).toHaveAttribute("data-state", "running");

    // `inert` の中の iframe にはフォーカスが入らない。スマホで枠の上をなぞっても
    // ページ送りを奪わない。
    await expect(heroStage(page)).toHaveAttribute("inert", "");
    await expect(page.locator(".hero-caption")).toBeVisible();
  });

  test.describe("動きを減らす設定のとき", () => {
    test.use({ reducedMotion: "reduce" });

    test("最初の 1 枚を描いて止まる", async ({ page }) => {
      await page.goto("/");
      await expect(heroStage(page)).toHaveAttribute("data-state", "running");

      // 描画は出るが、描き続けない。
      expect(await isLooping(await sketchFrame(page))).toBe(false);
    });
  });

  test.describe("JS が無いとき", () => {
    test.use({ javaScriptEnabled: false });

    test("見本は動かないが、説明とボタンとコードは読める", async ({ page }) => {
      await page.goto("/");

      await expect(heroStage(page).locator("iframe")).toHaveCount(0);
      await expect(heroStage(page).locator("pre.hero-code")).toContainText(
        "createCanvas"
      );
      // 動いていないのに「動いています」とは言わない。
      await expect(page.locator(".hero-caption")).toBeHidden();
      await expect(
        hero(page).getByRole("link", { name: "スケッチを書き始める" })
      ).toHaveAttribute("href", "/edit");
      await expect(
        hero(page).getByRole("link", { name: "作品を見る", exact: true })
      ).toHaveAttribute("href", "/explore");
    });
  });
});

test.describe("トップページの配り方", () => {
  test("共有キャッシュに載せ、正規 URL を申告する", async ({ page }) => {
    const response = await page.goto("/");

    expect(response?.headers()["cache-control"]).toBe(
      "public, max-age=0, s-maxage=60"
    );
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      /^https?:\/\/[^/]+\/$/
    );
    await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
  });

  test("ログイン済みでも同じ紹介ページが出る (フィードへ送らない)", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(
      page.locator("#site-account[data-ready='true']")
    ).toBeAttached();
    const header = page.locator("header.site-header");
    await header.getByRole("button", { name: "ログイン" }).click();
    // 利用規約に未同意なら同意の画面を挟む (#290)。
    await completeLogin(page, () =>
      page.locator("#login-consent .account-consent-proceed").click()
    );

    // 認可から戻る先はログインを始めたページ。ログイン後も紹介のまま。
    await expect(page).toHaveURL(/\/$/);
    await expect(
      header.getByRole("button", { name: /アカウントのメニュー/ })
    ).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      "p5.js を書いて"
    );
    await expect(
      hero(page).getByRole("link", { name: "作品を見る", exact: true })
    ).toBeVisible();
  });
});
