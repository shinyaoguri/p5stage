/**
 * 時刻を閲覧者のタイムゾーンで出す (#230)。
 *
 * 一覧・作品ページの HTML は共有キャッシュに載るので、サーバは JST で描いた文字を
 * `<time datetime>` に入れて配り、クライアントが閲覧者のタイムゾーンで描き直す
 * (`components/LocalTime.astro`)。ここで見るのは実ブラウザでしか確かめられない側 —
 * **描き直しが効いていること** (タイムゾーンで文字が変わり、`datetime` は変わらない) と、
 * JS が無ければ JST のまま残ること。
 *
 * 一覧のカードには時刻を出さない (#417 / ADR 0064 の追記 — 題と作者だけを重ねる) ので、
 * 確かめる場所は作品ページの「更新」。無限スクロールで足したカードの描き直しも、
 * 描き直す時刻が無くなったので見ない。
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
const PUBLIC_SKETCH_PATH = "/@e2e-author/E2EPublicSketch0";

const TOKYO = "Asia/Tokyo";
const NEW_YORK = "America/New_York";

function openContext(
  browser: Browser,
  options: { timezoneId: string; javaScriptEnabled?: boolean }
) {
  return browser.newContext({ baseURL: WEB_ORIGIN, ...options });
}

/** 種の公開作品のページにある「更新」の時刻。 */
function updatedTime(page: Page) {
  return page.locator(".sketch-updated time");
}

/** `datetime` を指定したタイムゾーンで描いた文字 (サーバと同じ書式)。 */
function expectedText(
  datetime: string,
  timeZone: string,
  dateOnly = false
): string {
  return formatDateTime(Date.parse(datetime), timeZone, "ja", dateOnly);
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
        // 系譜の派生した日は、日付だけを出す。
        dateOnly: element.getAttribute("data-local-time") === "date",
      }))
    );
  return times.filter(
    ({ datetime, text, dateOnly }) =>
      text !== expectedText(datetime, timeZone, dateOnly)
  );
}

test.describe("時刻を閲覧者のタイムゾーンで出す (#230)", () => {
  test("時刻は閲覧者のタイムゾーンで出て、datetime は同じ", async ({
    browser,
  }) => {
    const tokyo = await openContext(browser, { timezoneId: TOKYO });
    const newYork = await openContext(browser, { timezoneId: NEW_YORK });
    try {
      const tokyoPage = await tokyo.newPage();
      const newYorkPage = await newYork.newPage();
      await tokyoPage.goto(PUBLIC_SKETCH_PATH);
      await newYorkPage.goto(PUBLIC_SKETCH_PATH);

      const tokyoTime = updatedTime(tokyoPage);
      const newYorkTime = updatedTime(newYorkPage);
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
      await page.goto(PUBLIC_SKETCH_PATH);

      const time = updatedTime(page);
      const datetime = (await time.getAttribute("datetime")) ?? "";
      await expect(time).toHaveText(expectedText(datetime, TOKYO));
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
