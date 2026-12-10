/**
 * サイト共通のフッターと、ソースの入手経路 (#287 / AGPL 13 条 / ADR 0022)。
 *
 * 確かめるのは 4 つ。
 *
 * 1. 一覧・作品ページ・404 の**どこからでもソースへ辿れる** (13 条の義務の本体)。
 *    作品ページは全面表示でフッターを持たず、帯の「その他」のメニューから辿る (#466)
 * 2. 短いページでもフッターが**画面の下端**にある (本文の途中に浮かない)
 * 3. エディタにはフッターを載せず、**ログインしていなくても**左上のホームへ戻る
 *    リンクからトップのフッターへ辿れる (#306。アカウントメニューにはもう置かない)
 * 4. どこからでも稼働状況のページ (ADR 0050) へ辿れる (#425)
 */

import { expect, test, type Page } from "@playwright/test";

import {
  answerConfirm,
  confirmDialog,
  login,
  openAccountMenu,
  openEditor,
} from "./helpers";

/** ソースの置き場 (apps/web/src/lib/site/source.ts)。 */
const SOURCE_URL = "https://github.com/shinyaoguri/p5stage";

/** 稼働状況のページ (apps/web/src/lib/site/status.ts)。 */
const STATUS_URL = "https://status.p5stage.org";

/** フッターを持つページ (種は e2e/seed.sql)。 */
const PAGES_WITH_FOOTER = ["/", "/explore", "/no-such-page"];

/** 全面表示でフッターを持たない作品ページ (#466)。 */
const SKETCH_PATH = "/@e2e-author/E2EPublicSketch0";

function siteFooter(page: Page) {
  return page.locator("footer.site-footer");
}

test.describe("サイト共通のフッター", () => {
  for (const path of PAGES_WITH_FOOTER) {
    test(`${path} からソースコードへ辿れる`, async ({ page }) => {
      await page.goto(path);

      const footer = siteFooter(page);
      await expect(footer).toBeVisible();
      const sourceLink = footer.getByRole("link", { name: "ソースコード" });
      await expect(sourceLink).toHaveAttribute("href", SOURCE_URL);
      // 障害に気付いたときに確かめに行ける (#425)。
      const statusLink = footer.getByRole("link", { name: "稼働状況" });
      await expect(statusLink).toHaveAttribute("href", STATUS_URL);
      // 別サイトへのリンクは新しいタブで開き、今のページを離れさせない (#502)。
      for (const external of [sourceLink, statusLink]) {
        await expect(external).toHaveAttribute("target", "_blank");
        await expect(external).toHaveAttribute("rel", "noopener noreferrer");
      }
      // ライセンスの名前は載せない。入手経路はリポジトリで足りる (#317)。
      await expect(footer).not.toContainText("AGPL");
      // p5.js へのクレジットは載せない。並びの中で何のリンクか読み取れなかった。
      await expect(footer.locator('a[href^="https://p5js.org"]')).toHaveCount(
        0
      );
      // ページの終わりの合図。サイト内の導線はヘッダーが持つので重ねない (#308)。
      await expect(footer).toContainText(/p5stage\s*© \d{4}/);
      await expect(
        footer.getByRole("link", { name: "作品を見る" })
      ).toHaveCount(0);
    });
  }

  test("短いページでもフッターは画面の下端にある", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/no-such-page");

    const box = await siteFooter(page).boundingBox();
    expect(box).not.toBeNull();
    // 下端が画面の下端に揃い、はみ出してスクロールが生まれてもいない。
    expect(Math.round(box!.y + box!.height)).toBe(800);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollHeight - window.innerHeight
      )
    ).toBeLessThanOrEqual(0);
  });

  test("広い画面では名前とリンクを 1 段に並べる", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/explore");

    const footer = siteFooter(page);
    await expect(footer).toBeVisible();
    // 2 つの位置は同じフレームで測る (#433)。`/explore` はカードの読み込みでレイアウトが
    // 動くので、`boundingBox()` を 2 回に分けると、間にフッターごと縦にずれて差が出る。
    const offset = await footer.evaluate((root) => {
      const centerY = (element: Element | null | undefined): number => {
        if (element == null) throw new Error("フッターの要素が見つかりません");
        const rect = element.getBoundingClientRect();
        return rect.top + rect.height / 2;
      };
      const source = [...root.querySelectorAll("a")].find(
        (link) => link.textContent?.trim() === "ソースコード"
      );
      return Math.abs(
        centerY(root.querySelector(".site-footer-logo")) - centerY(source)
      );
    });
    // 縦の中心がほぼ揃う (別の段に落ちていない)。
    expect(offset).toBeLessThan(4);
  });

  test("狭い画面では左揃えのまま折り返し、横にはみ出さない", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/explore");

    await expect(siteFooter(page)).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth
      )
    ).toBeLessThanOrEqual(0);
    // 中央には寄せず、ヘッダーのロゴと同じ縦の線に名前が並ぶ (#473)。
    const left = await page.evaluate(() => {
      const x = (selector: string): number => {
        const element = document.querySelector(selector);
        if (element === null) throw new Error(`${selector} が見つかりません`);
        return Math.round(element.getBoundingClientRect().left);
      };
      return { header: x(".site-logo"), footer: x(".site-footer-logo") };
    });
    expect(left.footer).toBe(left.header);
  });
});

test.describe("作品ページのソースの入手経路 (#466)", () => {
  /** 帯の「その他」を押して、開いたメニューを返す。 */
  async function openMore(page: Page) {
    await page.locator("#sketch-more-toggle").click();
    const menu = page.locator("#sketch-more");
    await expect(menu).toBeVisible();
    return menu;
  }

  test("フッターは載せず、帯の「その他」からソースコードへ辿れる", async ({
    page,
  }) => {
    await page.goto(SKETCH_PATH);
    await expect(siteFooter(page)).toHaveCount(0);

    const menu = await openMore(page);
    // アイコンだけにせず、文字のリンクで出す (13 条の「目立つ形で」)。
    const source = menu.getByRole("link", { name: "ソースコード" });
    await expect(source).toBeVisible();
    await expect(source).toHaveAttribute("href", SOURCE_URL);
    // 作品を見ているページを残して、外へは新しいタブで出る。
    await expect(source).toHaveAttribute("target", "_blank");
    await expect(menu.getByRole("link", { name: "稼働状況" })).toHaveAttribute(
      "href",
      STATUS_URL
    );
    await expect(menu).not.toContainText("AGPL");

    // Esc で閉じる (ネイティブの popover)。
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
  });

  test.describe("スクリプトが動かなくても", () => {
    test.use({ javaScriptEnabled: false });

    test("「その他」は開き、ソースコードへ辿れる", async ({ page }) => {
      await page.goto(SKETCH_PATH);
      const menu = await openMore(page);
      await expect(
        menu.getByRole("link", { name: "ソースコード" })
      ).toHaveAttribute("href", SOURCE_URL);
    });
  });
});

test.describe("エディタのソースの入手経路", () => {
  test("フッターは載せず、ホームへ戻るリンクからトップのフッターへ辿れる", async ({
    page,
  }) => {
    await openEditor(page);

    await expect(siteFooter(page)).toHaveCount(0);

    // 未ログインのまま。リンクはスクリプトを待たずマークアップにある (ADR 0022)。
    const home = page.getByRole("link", { name: "ホームへ戻る" });
    await expect(home).toBeVisible();
    await expect(home).toHaveAttribute("href", "/");
    // 書きかけは下書きに残るので、同じタブで移る。
    await expect(home).not.toHaveAttribute("target", /.+/);

    // 押すと確認を挟む (誤って押してもエディタを離れない)。
    await home.click();
    await answerConfirm(page, "離れる");
    await expect(page).toHaveURL(/\/$/);
    await expect(
      siteFooter(page).getByRole("link", { name: "ソースコード" })
    ).toHaveAttribute("href", SOURCE_URL);
  });

  test("ホームへ戻るリンクはロゴを出し、押すと確認を挟む", async ({ page }) => {
    await openEditor(page);
    const home = page.getByRole("link", { name: "ホームへ戻る" });

    // 印はアプリのロゴ (LogoMark。#545)。名前はリンクが持つので印は読み上げない。
    const logo = home.locator("svg.logo-mark");
    await expect(logo).toHaveAttribute("aria-hidden", "true");
    await expect(logo).toBeVisible();
    // 主色はその面の `--accent` で塗る (明るい面でも「p5」の文字と同じティールになる)。
    const { fill, accent } = await logo
      .locator(".logo-mark-tile")
      .evaluate((tile) => {
        const probe = document.createElement("span");
        probe.style.color = "var(--accent)";
        document.body.append(probe);
        const accent = getComputedStyle(probe).color;
        probe.remove();
        return { fill: getComputedStyle(tile).fill, accent };
      });
    expect(fill).toBe(accent);
    // タブのアイコンの写しが画像として読めること。SVG が XML として壊れていても
    // (コメントの中の `--` など) 空の枠が出るだけなので、描けた大きさで見る (#511)。
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const img = new Image();
          img.src = "/favicon.svg";
          await img.decode().catch(() => undefined);
          return img.naturalWidth;
        })
      )
      .toBeGreaterThan(0);

    // 取り消せばエディタに留まる。
    await home.click();
    expect(await answerConfirm(page, "やめる")).toContain("ホームへ戻ります");
    await expect(confirmDialog(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/edit/);
    await expect(page.locator("#editor")).toBeVisible();

    // 了承すればホームへ移る。
    await home.click();
    await answerConfirm(page, "離れる");
    await expect(page).toHaveURL(/\/$/);
  });

  test.describe("スクリプトが動かなくても", () => {
    test.use({ javaScriptEnabled: false });

    test("ホームへ戻るリンクは出ている", async ({ page }) => {
      await page.goto("/edit");
      await expect(
        page.getByRole("link", { name: "ホームへ戻る" })
      ).toHaveAttribute("href", "/");
    });
  });

  for (const loggedIn of [false, true]) {
    test(`アカウントメニューにソースコードの項目は無い (${loggedIn ? "ログイン中" : "未ログイン"})`, async ({
      page,
    }) => {
      await openEditor(page);
      if (loggedIn) await login(page);

      await openAccountMenu(page);
      const menu = page.locator("#account-menu");
      // 項目が揃うまで待ってから、無いことを確かめる (空のうちに見て通らないように)。
      await expect(menu.locator(loggedIn ? "#logout" : "#login")).toBeVisible();
      await expect(
        menu.getByRole("link", { name: /ソースコード/ })
      ).toHaveCount(0);
      await expect(menu.locator(`a[href="${SOURCE_URL}"]`)).toHaveCount(0);
    });
  }
});
