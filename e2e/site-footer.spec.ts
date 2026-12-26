/**
 * サイト共通のフッターと、ソースの入手経路 (#287 / AGPL 13 条 / ADR 0022)。
 *
 * 確かめるのは 5 つ。
 *
 * 1. 一覧・作品ページ・404 の**どこからでもソースへ辿れる** (13 条の義務の本体)。
 *    作品ページは全面表示でフッターを持たず、帯の「その他」のメニューから辿る (#466)
 * 2. 短いページでもフッターが**画面の下端**にある (本文の途中に浮かない)
 * 3. エディタにはフッターを載せず、**ログインしていなくても**左上のホームへ戻る
 *    リンクからトップのフッターへ辿れる (#306。アカウントメニューにはもう置かない)
 * 4. どこからでも稼働状況のページ (ADR 0050) へ辿れる (#425)
 * 5. どのページでも同じに支援のページへ辿れる (#729。ページの中身は sponsor.spec.ts)
 */

import { expect, test, type Page } from "@playwright/test";

import { FAKE_VIEWER } from "./fake-github/viewer";
import { answerConfirm, confirmDialog, login, openEditor } from "./helpers";

/** ソースの置き場 (apps/web/src/lib/site/source.ts)。 */
const SOURCE_URL = "https://github.com/shinyaoguri/p5stage";

/** 稼働状況のページ (apps/web/src/lib/site/status.ts)。 */
const STATUS_URL = "https://status.p5stage.org";

/** フッターを持つページ (種は e2e/seed.sql)。 */
const PAGES_WITH_FOOTER = ["/", "/explore", "/sponsor", "/no-such-page"];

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
      const externalLinks = [sourceLink, statusLink];
      // 支援はサイト内の説明のページを挟む。直接 GitHub Sponsors へは出さない (ADR 0143)。
      await expect(
        footer.getByRole("link", { name: "支援する" })
      ).toHaveAttribute("href", "/sponsor");
      // 本番と同じく、テスト対象のビルドに渡した SHA を照合する (#814)。
      const sha = process.env.GITHUB_SHA;
      const revision = footer.locator('a[href*="/commit/"]');
      if (sha && /^[0-9a-f]{40}$/.test(sha)) {
        await expect(revision).toBeVisible();
        // 8 桁の意味を示す印も同じリンクに含め、読み上げはリンク名に任せる (#838)。
        await expect(revision.locator('svg[aria-hidden="true"]')).toBeVisible();
        await expect(revision).toHaveText(sha.slice(0, 8));
        await expect(revision).toHaveAccessibleName(
          `p5stage のコミット ${sha.slice(0, 8)}`
        );
        await expect(revision).toHaveAttribute(
          "href",
          `${SOURCE_URL}/commit/${sha}`
        );
        externalLinks.push(revision);
      } else {
        await expect(revision).toHaveCount(0);
        await expect(footer.locator(".site-footer-source svg")).toHaveCount(0);
      }
      // 別サイトへのリンクは新しいタブで開き、今のページを離れさせない (#502)。
      for (const external of externalLinks) {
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
    // 中央には寄せず、本文と同じ左右の余白 (`--page-gutter`) の縦の線に名前が並ぶ (#473)。
    // 帯のロゴは狭い幅では全ページの帯と同じ `--bar-inset` に乗る (ADR 0117 決定 4) ので、
    // ここで見るのは本文の側。
    const left = await page.evaluate(() => {
      const footer = document.querySelector(".site-footer-logo");
      if (footer === null)
        throw new Error(".site-footer-logo が見つかりません");
      const probe = document.createElement("div");
      probe.style.width = "var(--page-gutter)";
      document.body.append(probe);
      const gutter = probe.getBoundingClientRect().width;
      probe.remove();
      return {
        gutter: Math.round(gutter),
        footer: Math.round(footer.getBoundingClientRect().left),
      };
    });
    expect(left.footer).toBe(left.gutter);
  });
});

/**
 * 作品ページとエディタは全面表示でフッターを持たない。ソースの入手経路 (AGPL 13 条 —
 * ADR 0022) は、帯の右端のメニュー (両画面で同じ部品 — ADR 0099 決定 5) の最初の群に
 * 文字のリンクで置く。器は HTML に描く popover で、未ログインでも JS 無しでも開く。
 */
for (const screen of [
  { name: "作品ページ", path: SKETCH_PATH },
  { name: "エディタ", path: "/edit" },
] as const) {
  test.describe(`${screen.name}のソースの入手経路 (#466 → ADR 0099)`, () => {
    /** 右端のメニューを押して、開いた器を返す。 */
    async function openBarMenu(page: Page) {
      await page.locator("#account-menu-toggle").click();
      const menu = page.locator("#account-menu");
      await expect(menu).toBeVisible();
      return menu;
    }

    test("フッターは載せず、右端のメニューの最初の群からソースコードへ辿れる", async ({
      page,
    }) => {
      await page.goto(screen.path);
      await expect(siteFooter(page)).toHaveCount(0);

      const menu = await openBarMenu(page);
      // アイコンだけにせず、文字のリンクで出す (13 条の「目立つ形で」)。
      const source = menu.getByRole("link", { name: "ソースコード" });
      await expect(source).toBeVisible();
      await expect(source).toHaveAttribute("href", SOURCE_URL);
      // 見ている (書いている) ページを残して、外へは新しいタブで出る。
      await expect(source).toHaveAttribute("target", "_blank");
      await expect(
        menu.getByRole("link", { name: "稼働状況" })
      ).toHaveAttribute("href", STATUS_URL);
      await expect(menu.getByRole("link", { name: "トップ" })).toHaveAttribute(
        "href",
        "/"
      );
      await expect(menu).not.toContainText("AGPL");

      // アカウントの節より前にある (ログインの導線に押し出されない)。
      await expect(
        page.locator(".account-panel[data-ready='true']")
      ).toBeAttached();
      const order = await menu.evaluate((element) => {
        const source = element.querySelector("#bar-menu-source");
        const login = element.querySelector("#login");
        if (source === null || login === null) return null;
        return Boolean(
          source.compareDocumentPosition(login) &
          Node.DOCUMENT_POSITION_FOLLOWING
        );
      });
      expect(order).toBe(true);

      // Esc で閉じる (ネイティブの popover)。
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
    });

    test("ログイン中もソースコードは最初の群にあり、アカウントの節はその後に足される", async ({
      page,
    }) => {
      await openEditor(page);
      await login(page);
      await page.goto(screen.path);
      await expect(
        page.locator(".account-panel[data-ready='true']")
      ).toBeAttached();

      const menu = await openBarMenu(page);
      const items = await menu
        .locator(".menu-item:visible, .menu-note:visible")
        .allTextContents();
      const trimmed = items.map((text) => text.trim());
      expect(trimmed.indexOf("ソースコード")).toBeLessThan(
        trimmed.indexOf(`@${FAKE_VIEWER.login}`)
      );
      await expect(
        menu.getByRole("link", { name: "自分のページ" })
      ).toHaveAttribute("href", `/@${FAKE_VIEWER.login}`);
      await expect(menu.locator("#logout")).toBeVisible();
      await expect(menu.locator("#login")).toBeHidden();
    });

    test.describe("スクリプトが動かなくても", () => {
      test.use({ javaScriptEnabled: false });

      test("右端のメニューは開き、ソースコードへ辿れる", async ({ page }) => {
        await page.goto(screen.path);
        const menu = await openBarMenu(page);
        await expect(
          menu.getByRole("link", { name: "ソースコード" })
        ).toHaveAttribute("href", SOURCE_URL);
      });
    });
  });
}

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
    expect(await answerConfirm(page, "やめる")).toContain("下書きに残ります");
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
});
