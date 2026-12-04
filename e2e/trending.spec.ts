/**
 * 人気順 (`/explore?sort=trending` — #201 / ADR 0033 の決定 5)。
 *
 * スコアは日次の Cron が計算して D1 に書き (`trending-store.ts`)、一覧はそれで並べる。
 * ここで実ブラウザから確かめるのは 4 つ。
 *
 * 1. **並びの切り替え** — 見出しの下のリンクで新着と人気を行き来でき、今の並びに
 *    `aria-current` が付く (JS 不要のリンク)
 * 2. **Cron でスコアが書かれて並びが変わる** — 反応の多い作品が上に来る。スコアが 0 の
 *    作品 (反応が無い・Cron がまだ計算していない) は人気順に出ない
 * 3. **ページ送りのカーソルにスコアが載らない** — URL に出るのは作品 ID だけ
 *    (スコアからは閲覧数を逆算できる — 決定 6)
 * 4. **形の違う URL は 404** で、共有キャッシュに載せない
 *
 * 反応は閲覧数で付ける。閲覧の点は偽の SQL API (`fake-cloudflare/analytics.ts`) へ
 * このテストが直に置き、Cron (`wrangler dev --test-scheduled` の `/__scheduled`) が
 * 閲覧数を畳んだ後にスコアを計算する (`views.spec.ts` と同じ道)。
 *
 * **並行する spec も Cron を起こし、作品に反応を付ける。** 一覧の中の絶対位置は
 * 見ず、このテストが作った作品どうしの相対順だけを見る。
 */

import {
  expect,
  test,
  type Browser,
  type Page,
  type TestInfo,
} from "@playwright/test";

import { FAKE_POINTS_PATH } from "./fake-cloudflare/analytics";
import { login, openEditor, saveNewSketch } from "./helpers";
import { FAKE_GITHUB_ORIGIN, WEB_ORIGIN } from "./origins";

const EXPLORE_PATH = "/explore";
const TRENDING_PATH = "/explore?sort=trending";
const PAGE_SIZE = 24;

/** Cron がスコアを書くまでの待ち (並行する spec も同じ口を叩くので、何度か起こす)。 */
const CRON_WAIT_MS = 30_000;

/** Playwright の既定の枠。待ちの分をこれに足して各テストの枠にする。 */
const BASE_TIMEOUT_MS = 30_000;

const DAY_SECONDS = 24 * 60 * 60;

function cardTitles(page: Page): Promise<string[]> {
  return page
    .locator("[data-infinite-items] > li .card-title")
    .allTextContents();
}

function sortLink(page: Page, name: "新着" | "人気") {
  return page
    .getByRole("navigation", { name: "並び" })
    .getByRole("link", { name, exact: true });
}

function moreLink(page: Page) {
  return page.getByRole("link", { name: "もっと見る" });
}

/** Cron を起こす。ほかの仕事の成否はここでは見ない (スコアの計算は失敗を外へ漏らさない)。 */
async function runCron(page: Page): Promise<void> {
  await page.request.get(`${WEB_ORIGIN}/__scheduled`);
}

/**
 * 別のコンテキストでログインし、公開作品を 1 つ保存して ID を返す。
 *
 * 同じページで続けて保存すると下書きの持ち越しが絡むので、作品ごとにまっさらな
 * コンテキストで作る。
 */
async function savePublicSketch(
  browser: Browser,
  title: string
): Promise<string> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await openEditor(page);
  await login(page);
  const id = await saveNewSketch(page, title, "public");
  await context.close();
  return id;
}

/**
 * 偽 AE に、その作品の閲覧の点を置く (丸ごと置き換え)。
 *
 * 時刻は**ちょうど 1 日前**。畳むのは終わった日 (JST) だけで、直近 2 日は毎回
 * 畳み直すので、テストの途中で日付が変わっても数えられる (`views.spec.ts` と同じ)。
 */
async function putViews(
  page: Page,
  sketchId: string,
  visitors: number
): Promise<void> {
  const timestamp = Math.floor(Date.now() / 1000) - DAY_SECONDS;
  const response = await page.request.put(
    `${FAKE_GITHUB_ORIGIN}${FAKE_POINTS_PATH}/${sketchId}`,
    {
      data: {
        points: Array.from({ length: visitors }, (_, index) => ({
          visitor: `trending-${sketchId}-${String(index)}`,
          timestamp,
        })),
      },
    }
  );
  expect(response.status()).toBe(200);
}

/** 実行をまたいで残る D1 の作品と取り違えないよう、題に実行ごとの印を付ける。 */
function runMark(testInfo: TestInfo): string {
  return `${String(Date.now())}-${String(testInfo.workerIndex)}`;
}

test.describe("並びの切り替え", () => {
  test("新着と人気をリンクで行き来でき、今の並びに aria-current が付く", async ({
    page,
  }) => {
    await page.goto(EXPLORE_PATH);

    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "新着の作品"
    );
    await expect(sortLink(page, "新着")).toHaveAttribute(
      "aria-current",
      "page"
    );
    await expect(sortLink(page, "人気")).not.toHaveAttribute("aria-current");

    await sortLink(page, "人気").click();

    await expect(page).toHaveURL(TRENDING_PATH);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "人気の作品"
    );
    await expect(sortLink(page, "人気")).toHaveAttribute(
      "aria-current",
      "page"
    );
    await expect(sortLink(page, "新着")).not.toHaveAttribute("aria-current");
    // 1 ページ目はその並びの URL を正典にする。
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      `${WEB_ORIGIN}${TRENDING_PATH}`
    );

    await sortLink(page, "新着").click();
    await expect(page).toHaveURL(EXPLORE_PATH);
  });
});

test.describe("Cron で並びが変わる", () => {
  test("反応の多い作品が上に来て、スコアが 0 の作品は人気順に出ない", async ({
    page,
    browser,
  }, testInfo) => {
    test.setTimeout(BASE_TIMEOUT_MS * 2 + CRON_WAIT_MS);

    const mark = runMark(testInfo);
    const more = `E2E 人気順 多い ${mark}`;
    const fewer = `E2E 人気順 少ない ${mark}`;
    const quiet = `E2E 人気順 反応なし ${mark}`;

    const moreId = await savePublicSketch(browser, more);
    const fewerId = await savePublicSketch(browser, fewer);
    await savePublicSketch(browser, quiet);

    // まだ Cron が計算していない。どれも 0 なので、人気順には 1 つも出ない。
    await page.goto(TRENDING_PATH);
    const before = await cardTitles(page);
    expect(before).not.toContain(more);
    expect(before).not.toContain(fewer);
    expect(before).not.toContain(quiet);

    // 昨日、40 人と 10 人が見た。反応の無い作品はそのまま。
    await putViews(page, moreId, 40);
    await putViews(page, fewerId, 10);

    await expect
      .poll(
        async () => {
          await runCron(page);
          await page.goto(TRENDING_PATH);
          const titles = await cardTitles(page);
          return titles.includes(more) && titles.includes(fewer);
        },
        { message: "Cron の後も人気順に出ません", timeout: CRON_WAIT_MS }
      )
      .toBe(true);

    const titles = await cardTitles(page);
    expect(titles.indexOf(more)).toBeLessThan(titles.indexOf(fewer));
    // 反応の無い作品はスコアが 0 のまま。人気順には出ない (同じ公開作品の 2 つは
    // 出ているので、選定の条件で落ちたのではない)。
    expect(titles).not.toContain(quiet);
  });
});

test.describe("人気順のページ送り (JS 無し)", () => {
  test.use({ javaScriptEnabled: false });

  test("「もっと見る」のカーソルは作品 ID だけで、スコアが URL に載らない", async ({
    page,
  }) => {
    test.setTimeout(BASE_TIMEOUT_MS + CRON_WAIT_MS);

    // 群れ (e2e/seed.sql の 30 件) には種のいいねが 1 つずつ付いているので、Cron の
    // 後は 1 ページ (24 件) を超える作品が人気順に並ぶ。種は行を作り直すので、
    // この実行で Cron が 1 度走るまでは 0 のまま。
    await expect
      .poll(
        async () => {
          await runCron(page);
          await page.goto(TRENDING_PATH);
          return moreLink(page).count();
        },
        { message: "人気順に続きのページができません", timeout: CRON_WAIT_MS }
      )
      .toBe(1);

    await expect(page.locator("[data-infinite-items] > li")).toHaveCount(
      PAGE_SIZE
    );

    await moreLink(page).click();

    // 作品 ID (16 字) だけ。新着の `<updatedAt>.<id>` の形でも、数でもない。
    await expect(page).toHaveURL(
      /\/explore\?sort=trending&before=[A-Za-z0-9_-]{16}$/
    );
    await expect(
      page.locator("[data-infinite-items] > li").first()
    ).toBeVisible();
    // 続きのページは検索エンジンに並べない。
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      /noindex/
    );
    await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
    // 境目の抜けと重なりは単体テスト (`trending-list.test.ts`) が見る。ここでは
    // 並行する spec の Cron がページの間にスコアを書き直しうるので見ない。
  });
});

test.describe("形の違う URL", () => {
  for (const path of [
    "/explore?sort=popular",
    "/explore?sort=",
    "/explore?sort=latest",
    "/explore?sort=trending&before=",
    // 新着の形のカーソルを人気順に付けた。
    "/explore?sort=trending&before=1700000000000.E2ECrowd00000001",
    // 人気順の形のカーソルを新着に付けた。
    "/explore?before=E2ECrowd00000001",
    // 境目の作品が人気順に無い (無い作品・限定公開でスコアが 0)。
    "/explore?sort=trending&before=E2ENoSuchSketch0",
    "/explore?sort=trending&before=E2EUnlistedSkt01",
  ]) {
    test(`${path} は 404 で、共有キャッシュに載せない`, async ({ request }) => {
      const response = await request.get(path);
      expect(response.status()).toBe(404);
      expect(response.headers()["cache-control"]).toBe("no-store");
    });
  }
});
