/**
 * 時刻を閲覧者のタイムゾーンで出す (#230)。
 *
 * 一覧・作品ページの HTML は共有キャッシュに載るので、サーバは JST で描いた文字を
 * `<time datetime>` に入れて配り、クライアントが閲覧者のタイムゾーンで描き直す
 * (`components/LocalTime.astro`)。ここで見るのは実ブラウザでしか確かめられない側 —
 * **描き直しが効いていること** (タイムゾーンで文字が変わり、`datetime` は変わらない)、
 * JS が無ければ JST のまま残ること、無限スクロールで後から足したカードも描き直すこと。
 * 書式そのもの (日付・年の変わり目など) は単体テスト (`apps/web/test/date-time.test.ts`)
 * が見る。
 *
 * 期待値はサーバと同じ書式の関数で組み立てる。ここで確かめたいのは「どのタイムゾーンで
 * 描かれたか」で、書式の細部ではないため。New York と東京は常に 13〜14 時間ずれるので、
 * 同じ時刻が同じ文字になることはない。
 */

import { type Browser, expect, type Page, test } from "@playwright/test";

import { formatDateTime } from "../apps/web/src/lib/time/date-time";
import { WEB_ORIGIN } from "./origins";

/** 種として置いてある作品 (e2e/seed.sql)。 */
const PUBLIC_TITLE = "E2E 公開スケッチ";
const PUBLIC_SKETCH_PATH = "/@e2e-author/E2EPublicSketch0";

/**
 * その作品が並ぶ一覧。**`/explore` は使わない** — 並列に走るほかの spec が公開作品を
 * 保存すると、新着の 1 ページ目 (24 件) から種の作品が押し出される (CI で落ちた)。
 * 種の作者としてログインするテストは無いので、作者のページの並びは動かない。
 */
const AUTHOR_PATH = "/@e2e-author";

/** 公開作品をちょうど 30 件持つ作者 (e2e/seed.sql)。1 ページは 24 件。 */
const CROWD_PATH = "/@e2e-crowd";
const CROWD_SIZE = 30;
const PAGE_SIZE = 24;

const TOKYO = "Asia/Tokyo";
const NEW_YORK = "America/New_York";

function openContext(
  browser: Browser,
  options: { timezoneId: string; javaScriptEnabled?: boolean }
) {
  return browser.newContext({ baseURL: WEB_ORIGIN, ...options });
}

/** 種の公開作品のカードにある時刻。 */
function cardTime(page: Page) {
  return page.getByRole("link", { name: PUBLIC_TITLE }).locator("time");
}

/** `datetime` を指定したタイムゾーンで描いた文字 (サーバと同じ書式)。 */
function expectedText(datetime: string, timeZone: string): string {
  return formatDateTime(Date.parse(datetime), timeZone);
}

/**
 * ページにある描き直し対象の時刻のうち、`timeZone` の文字になっていないもの。
 *
 * 描き直しはページを読んだ後に走るので、呼ぶ側は `expect.poll` で待つ。
 */
async function mismatchedTimes(page: Page, timeZone: string) {
  const times = await page
    .locator("time[data-local-time]")
    .evaluateAll((elements) =>
      elements.map((element) => ({
        datetime: element.getAttribute("datetime") ?? "",
        text: element.textContent ?? "",
      }))
    );
  return times.filter(
    ({ datetime, text }) => text !== expectedText(datetime, timeZone)
  );
}

test.describe("時刻を閲覧者のタイムゾーンで出す (#230)", () => {
  test("一覧のカードの時刻は閲覧者のタイムゾーンで出て、datetime は同じ", async ({
    browser,
  }) => {
    const tokyo = await openContext(browser, { timezoneId: TOKYO });
    const newYork = await openContext(browser, { timezoneId: NEW_YORK });
    try {
      const tokyoPage = await tokyo.newPage();
      const newYorkPage = await newYork.newPage();
      await tokyoPage.goto(AUTHOR_PATH);
      await newYorkPage.goto(AUTHOR_PATH);

      const tokyoTime = cardTime(tokyoPage);
      const newYorkTime = cardTime(newYorkPage);
      const datetime = (await tokyoTime.getAttribute("datetime")) ?? "";
      expect(datetime).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      // 同じ作品の同じ時刻。HTML (共有キャッシュに載る) は閲覧者によらない。
      await expect(newYorkTime).toHaveAttribute("datetime", datetime);

      await expect(tokyoTime).toHaveText(expectedText(datetime, TOKYO));
      await expect(newYorkTime).toHaveText(expectedText(datetime, NEW_YORK));
      expect(await newYorkTime.textContent()).not.toBe(
        await tokyoTime.textContent()
      );
    } finally {
      await tokyo.close();
      await newYork.close();
    }
  });

  test("JS が無いときは、閲覧者が New York でも JST の文字が出る", async ({
    browser,
  }) => {
    const context = await openContext(browser, {
      timezoneId: NEW_YORK,
      javaScriptEnabled: false,
    });
    try {
      const page = await context.newPage();
      await page.goto(AUTHOR_PATH);

      const time = cardTime(page);
      const datetime = (await time.getAttribute("datetime")) ?? "";
      await expect(time).toHaveText(expectedText(datetime, TOKYO));
    } finally {
      await context.close();
    }
  });

  test("無限スクロールで足したカードの時刻も描き直す", async ({ browser }) => {
    const context = await openContext(browser, { timezoneId: NEW_YORK });
    try {
      const page = await context.newPage();
      await page.goto(CROWD_PATH);

      const cards = page.locator("[data-infinite-items] > li");
      await expect(cards).toHaveCount(PAGE_SIZE);
      await page
        .getByRole("link", { name: "もっと見る" })
        .scrollIntoViewIfNeeded();
      await expect(cards).toHaveCount(CROWD_SIZE);

      // 足した 6 枚も含めて全部が New York の文字 (JST のまま残っていない)。
      await expect(page.locator("time[data-local-time]")).toHaveCount(
        CROWD_SIZE
      );
      await expect.poll(() => mismatchedTimes(page, NEW_YORK)).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("作品ページの更新・履歴の時刻も閲覧者のタイムゾーンで出る", async ({
    browser,
  }) => {
    const context = await openContext(browser, { timezoneId: NEW_YORK });
    try {
      const page = await context.newPage();
      await page.goto(PUBLIC_SKETCH_PATH);

      const updated = page.locator(".sketch-updated time");
      const datetime = (await updated.getAttribute("datetime")) ?? "";
      await expect(updated).toHaveText(expectedText(datetime, NEW_YORK));
      // 履歴 (版が 2 つ以上あれば出る) も同じ部品で描いている。
      await expect.poll(() => mismatchedTimes(page, NEW_YORK)).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
