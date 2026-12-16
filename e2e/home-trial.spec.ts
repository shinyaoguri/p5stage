/**
 * 見本帳の本体のトップの案 (#900 / #948)。データの量を切り替えても入口が残ることと、作品から
 * 収録先をたどってステージで再生できることだけを見る。案を選んで試行を消すときに一緒に消す。
 */

import { expect, test, type Locator, type Page } from "@playwright/test";

/** 案ごとの、常設の入口の場所 (棚の見出し・一番上の切り替え・大きな作品の横の 3 行)。 */
const ENTRIES = {
  A: "[data-shelf]",
  B: '[data-part="switch"]',
  C: '[data-part="ties"]',
} as const;
const LABELS = ["A", "B", "C"] as const;

async function openOption(page: Page, label: string): Promise<Locator> {
  await page.goto("/design#trial-home");
  return page.locator(`[data-home-trial="${label}"]`);
}

const state = (option: Locator, value: string) =>
  option.locator(`input[value="${value}"]`);
const screen = (option: Locator) => option.locator('[data-part="page"]');
const heading = (option: Locator) => screen(option).locator("h4");
const trail = (option: Locator) => option.locator('[data-part="trail"]');

for (const label of LABELS) {
  test.describe(`トップの案 ${label} (#900)`, () => {
    test("棚の中身が足りないときも、作品・ステージ・スタジオの入口が残る", async ({
      page,
    }) => {
      const option = await openOption(page, label);
      const home = option.locator('[data-part="home"]');
      const stageCards = home.locator('[data-shelf="stages"] .ht-card');
      const studioCards = home.locator('[data-shelf="studios"] .ht-card');
      await expect(stageCards.first()).toBeVisible();
      // 作品が 4 件に満たないスタジオは棚に出さない。個人のコレクションの棚も作らない。
      await expect(studioCards).toHaveCount(3);
      await expect(home).not.toContainText("はじめての p5.js 会");
      await expect(home).not.toContainText("選集");

      await state(option, "few").check();
      await expect(stageCards.first()).toBeHidden();
      await expect(studioCards.first()).toBeHidden();

      for (const [entry, title] of [
        ["works", "作品"],
        ["stages", "ステージ"],
        ["studios", "スタジオ"],
      ] as const) {
        await option
          .locator(`${ENTRIES[label]} [data-entry="${entry}"]`)
          .click();
        await expect(heading(option)).toHaveText(title);
        await expect(heading(option)).toBeFocused();
        await option.locator('[data-control="back"]').click();
        await expect(home).toBeVisible();
      }

      // 棚に出ない 0 件のスタジオも、一覧からは見つかる。
      await option.locator(`${ENTRIES[label]} [data-entry="studios"]`).click();
      await expect(screen(option)).toContainText("はじめての p5.js 会");
    });

    test("作品から選集とスタジオの回をたどり、同じステージで再生できる", async ({
      page,
    }) => {
      const option = await openOption(page, label);
      const go = (name: string) =>
        screen(option).getByRole("link", { name, exact: true }).click();

      await option
        .locator('[data-shelf="works"]')
        .getByRole("link", { name: /波紋の重なり/ })
        .click();
      await expect(screen(option).locator("[data-place]")).toHaveCount(2);
      await go("丸だけを集めた選集");
      await go("教室の壁 3 面で再生");
      await expect(heading(option)).toHaveText("丸だけを集めた選集");
      await expect(trail(option)).toHaveText(
        "トップ → 波紋の重なり → 丸だけを集めた選集 → 教室の壁 3 面で再生"
      );

      // 前へ・次へは端で回り、映すものと作品名・作者がそろって替わる。
      const credit = screen(option)
        .locator("[data-credit]")
        .filter({ visible: true });
      await expect(credit).toContainText("波紋の重なり @aoi · 1 / 4");
      await screen(option).locator('[data-step="-1"]').click();
      await expect(credit).toContainText("点と点 @ren · 4 / 4");
      await expect(
        screen(option).locator("[data-item]").filter({ visible: true })
      ).toHaveCount(1);
      await screen(option).locator('[data-step="1"]').click();
      await expect(credit).toContainText("1 / 4");

      // 同じステージの別のまとまり (スタジオの回) へ移れる。
      await go("第 3 回 円と反復 を再生");
      await expect(heading(option)).toHaveText("第 3 回 円と反復");
      await option.locator('[data-control="back"]').click();
      await expect(heading(option)).toHaveText("丸だけを集めた選集");

      // 量を変えると、無くなる画面に残らずトップへ戻る。
      await state(option, "few").check();
      await expect(option.locator('[data-part="home"]')).toBeVisible();
      await expect(trail(option)).toHaveText("トップ");
      expect(new URL(page.url()).pathname).toBe("/design");
    });

    test("作るからステージを作れ、狭い画面でもはみ出さない", async ({
      page,
    }) => {
      const option = await openOption(page, label);
      const overflow = () =>
        option.evaluate((element) => element.scrollWidth - element.clientWidth);
      const create = option.locator('[data-menu="create"]');

      await state(option, "narrow").check();
      for (const login of ["guest", "viewer"]) {
        await state(option, login).check();
        expect(await overflow()).toBeLessThanOrEqual(0);
      }
      await page.setViewportSize({ width: 360, height: 800 });
      for (const login of ["guest", "viewer"]) {
        await state(option, login).check();
        await create.locator("summary").click();
        await expect(
          create.getByRole("link", { name: "ステージを作る" })
        ).toBeInViewport({ ratio: 1 });
        expect(await overflow()).toBeLessThanOrEqual(0);
        await page.keyboard.press("Escape");
        await expect(create.locator("summary")).toBeFocused();
      }
      await create.locator("summary").click();
      await create.getByRole("link", { name: "ステージを作る" }).click();
      await expect(heading(option)).toHaveText("ステージを作る");
    });
  });
}
