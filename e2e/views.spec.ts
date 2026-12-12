/**
 * 作品の閲覧数 (#201 / ADR 0033 の決定 3・4・6)。
 *
 * 道は 3 つに分かれていて、それぞれを実ブラウザから確かめる。
 *
 * 1. **知らせる** — 作品が見えている状態で数秒動くと、作品ページが beacon を送る。
 *    作者本人は送らず、同じタブの再読み込みでも送らない
 * 2. **集計する** — 日次の Cron が Analytics Engine (AE) の SQL API で数え、D1 へ書く
 * 3. **見せる** — 数は作者にだけ出る。それ以外の人には出ず、HTML にも API にも載らない
 *
 * **1 と 2 は繋がっていない。** ローカルの `wrangler dev` は AE に書いた点を捨てるので、
 * beacon が届いたことは要求で見て、集計する元の点は偽の SQL API
 * (`fake-cloudflare/analytics.ts`) へこのテストが直に置く。Cron は
 * `wrangler dev --test-scheduled` が開く `/__scheduled` から起こす。
 */

import {
  expect,
  test,
  type Browser,
  type Page,
  type Request,
} from "@playwright/test";

import { FAKE_POINTS_PATH } from "./fake-cloudflare/analytics";
import { FAKE_VIEWER } from "./fake-github/viewer";
import {
  hasSketchCanvas,
  login,
  openEditor,
  openInfoPanel,
  saveAgain,
  saveNewSketch,
  typeIntoEditor,
  waitForSeal,
} from "./helpers";
import { FAKE_GITHUB_ORIGIN, WEB_ORIGIN } from "./origins";

/** 種として置いてある他人の作品 (e2e/seed.sql)。ログインする偽利用者とは別人。 */
const FOREIGN_ID = "E2EPublicSketch0";
const FOREIGN_PATH = `/@e2e-author/${FOREIGN_ID}`;
/** その作品に種が置いてある閲覧数 (e2e/seed.sql)。作者でない人には出てはいけない。 */
const FOREIGN_VIEWS = "987654";

/** 他人の限定公開の作品。 */
const UNLISTED_ID = "E2EUnlistedSkt01";
const UNLISTED_PATH = `/@e2e-author/${UNLISTED_ID}`;

/**
 * 作品が画面に出てから beacon を送るまでの長さ。`apps/web/src/lib/sketches/views.ts` の
 * `VIEW_DWELL_MS` と組。
 */
const VIEW_DWELL_MS = 5_000;

/** 作品が画面に出るまでの待ち。`playwright.config.ts` の `expect.timeout` と同じ長さ。 */
const RENDER_WAIT_MS = 15_000;

/** 「送らない」を見るときに、送るはずの時刻からさらに待つ長さ。 */
const QUIET_MARGIN_MS = 2_000;

/** beacon を待つ上限。画面に出るまでの待ちと、そこから送るまでの長さ。 */
const BEACON_WAIT_MS = RENDER_WAIT_MS + VIEW_DWELL_MS + QUIET_MARGIN_MS;

/** 「送らない」を見るために待つ長さ (作品が動き始めてから)。 */
const QUIET_WAIT_MS = VIEW_DWELL_MS + QUIET_MARGIN_MS;

/** Playwright の既定の枠。待ちの分をこれに足して各テストの枠にする。 */
const BASE_TIMEOUT_MS = 30_000;

/** Cron が数を D1 へ書くまでの待ち (並行する spec も同じ `/__scheduled` を叩くので、何度か起こす)。 */
const FOLD_WAIT_MS = 30_000;

const DAY_SECONDS = 24 * 60 * 60;

/** その作品への beacon か。 */
function isViewBeacon(sketchId: string): (request: Request) => boolean {
  return (request) =>
    request.method() === "POST" &&
    new URL(request.url()).pathname === `/api/sketches/${sketchId}/view`;
}

/** そのページが送った beacon を数え続ける。 */
function countBeacons(page: Page, sketchId: string): () => number {
  let count = 0;
  const matches = isViewBeacon(sketchId);
  page.on("request", (request) => {
    if (matches(request)) count += 1;
  });
  return () => count;
}

/** セッションを引き終えるまで待つ (`SketchActions` の `data-ready` 属性)。 */
async function settled(page: Page): Promise<void> {
  await expect(
    page.locator(".sketch-actions[data-ready='true']")
  ).toBeAttached();
}

/** 作品が動き始めるまで待つ。 */
async function running(page: Page): Promise<void> {
  await expect
    .poll(() => hasSketchCanvas(page), { message: "作品が動きません" })
    .toBe(true);
}

/** 閲覧数の置き場。 */
function viewCount(page: Page) {
  return page.locator("#sketch-views");
}

/** ページの中から叩く (同じオリジンからの要求として出どころの検査を通す)。 */
function callViewApi(
  page: Page,
  sketchId: string,
  method: "GET" | "POST"
): Promise<{ status: number; cache: string | null; body: string }> {
  return page.evaluate(
    async ([target, verb]) => {
      const response = await fetch(`/api/sketches/${target}/view`, {
        method: verb,
      });
      return {
        status: response.status,
        cache: response.headers.get("Cache-Control"),
        body: await response.text(),
      };
    },
    [sketchId, method] as const
  );
}

/**
 * 偽 AE に、その作品の点を置く (丸ごと置き換え)。
 *
 * 時刻は「今から何秒前か」で渡す。集計するのは終わった日 (JST) だけなので、
 * **ちょうど 1 日前**は、テストの途中で日付が変わっても集計し直す範囲 (直近 2 日) に入る。
 */
async function putPoints(
  page: Page,
  sketchId: string,
  points: readonly { visitor: string; secondsAgo: number }[]
): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const response = await page.request.put(
    `${FAKE_GITHUB_ORIGIN}${FAKE_POINTS_PATH}/${sketchId}`,
    {
      data: {
        points: points.map((point) => ({
          visitor: point.visitor,
          timestamp: now - point.secondsAgo,
        })),
      },
    }
  );
  expect(response.status()).toBe(200);
}

/** 作者として閲覧数を API から引く。 */
async function ownerViews(page: Page, sketchId: string): Promise<number> {
  const result = await callViewApi(page, sketchId, "GET");
  expect(result.status).toBe(200);
  return (JSON.parse(result.body) as { views: number }).views;
}

/** Cron を起こし、その作品の閲覧数が期待の値になるまで待つ。 */
async function foldUntil(
  page: Page,
  sketchId: string,
  views: number
): Promise<void> {
  await expect
    .poll(
      async () => {
        // 起こすだけ。ほかのジョブの成否はここでは見ない (集計は自分の失敗も
        // ほかの失敗も外へ波及させない作り)。
        await page.request.get(`${WEB_ORIGIN}/__scheduled`);
        return ownerViews(page, sketchId);
      },
      { message: "閲覧数が集計されません", timeout: FOLD_WAIT_MS }
    )
    .toBe(views);
}

/** cookie を持たない閲覧者として開く。 */
async function openAsVisitor(browser: Browser, path: string): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${WEB_ORIGIN}${path}`);
  return page;
}

test.describe("閲覧の知らせ (beacon)", () => {
  test("作品が数秒動くと送り、同じタブの再読み込みでは送らない", async ({
    page,
  }) => {
    test.setTimeout(BASE_TIMEOUT_MS + BEACON_WAIT_MS + QUIET_WAIT_MS);

    const beacons = countBeacons(page, FOREIGN_ID);
    const sent = page.waitForRequest(isViewBeacon(FOREIGN_ID), {
      timeout: BEACON_WAIT_MS,
    });
    const openedAt = Date.now();
    await page.goto(FOREIGN_PATH);
    await sent;

    // 開いてすぐには送らない。作品が出てから数秒待っている。
    expect(Date.now() - openedAt).toBeGreaterThanOrEqual(VIEW_DWELL_MS);
    expect(beacons()).toBe(1);

    // このタブは今日の分を送った。開き直しても、もう送らない。
    await page.reload();
    await settled(page);
    await running(page);
    await page.waitForTimeout(QUIET_WAIT_MS);
    expect(beacons()).toBe(1);
  });

  test("限定公開の作品でも送る (数は作者にしか見せない)", async ({ page }) => {
    test.setTimeout(BASE_TIMEOUT_MS + BEACON_WAIT_MS);

    const sent = page.waitForRequest(isViewBeacon(UNLISTED_ID), {
      timeout: BEACON_WAIT_MS,
    });
    await page.goto(UNLISTED_PATH);
    await sent;
  });

  test("作者本人は送らない", async ({ page }) => {
    test.setTimeout(BASE_TIMEOUT_MS + QUIET_WAIT_MS);

    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 閲覧数 作者の閲覧", "public");
    // 作品ページに中身が出るのは編集の回の区切りの後 (#679)。
    await waitForSeal(page, id);

    const beacons = countBeacons(page, id);
    await page.goto(`/s/${id}`);
    await settled(page);
    await running(page);
    await page.waitForTimeout(QUIET_WAIT_MS);

    expect(beacons()).toBe(0);
  });

  test("API は数えたかを返さず、キャッシュさせない", async ({ page }) => {
    await page.goto(FOREIGN_PATH);

    const accepted = await callViewApi(page, FOREIGN_ID, "POST");
    expect(accepted.status).toBe(204);
    expect(accepted.cache).toBe("no-store");
    expect(accepted.body).toBe("");

    // 無い作品は、作品ページと同じく 404。
    expect((await callViewApi(page, "E2ENoSuchSketch0", "POST")).status).toBe(
      404
    );

    // ブラウザの同じオリジンからではない要求は受けない (実行環境で動く他者の
    // コードから数を足せない — ADR 0008)。
    const foreign = await page.request.post(
      `${WEB_ORIGIN}/api/sketches/${FOREIGN_ID}/view`
    );
    expect(foreign.status()).toBe(403);
  });
});

test.describe("閲覧数の集計と表示", () => {
  for (const visibility of ["public", "unlisted"] as const) {
    test(`集計すると作者にだけ出る (${visibility})`, async ({
      page,
      browser,
    }) => {
      test.setTimeout(BASE_TIMEOUT_MS + FOLD_WAIT_MS);

      await openEditor(page);
      await login(page);
      const id = await saveNewSketch(
        page,
        `E2E 閲覧数 集計 ${visibility}`,
        visibility
      );
      const path = `/@${FAKE_VIEWER.login}/${id}`;

      // まだ誰も見ていない。作者には 0 が出る。
      await page.goto(path);
      await settled(page);
      await expect(viewCount(page)).toHaveText("閲覧 0");

      // 昨日、3 人が見た。うち 1 人は 2 回 (重複は 1 人にまとめられる)。
      // 1 時間後の点は、まだ終わっていない日の分なので数えない。
      await putPoints(page, id, [
        { visitor: "visitor-1", secondsAgo: DAY_SECONDS },
        { visitor: "visitor-1", secondsAgo: DAY_SECONDS },
        { visitor: "visitor-2", secondsAgo: DAY_SECONDS },
        { visitor: "visitor-3", secondsAgo: DAY_SECONDS },
        { visitor: "visitor-4", secondsAgo: -3600 },
      ]);
      await foldUntil(page, id, 3);

      // もう一度集計しても増えない (同じ日を二重に数えない)。
      await page.request.get(`${WEB_ORIGIN}/__scheduled`);
      expect(await ownerViews(page, id)).toBe(3);

      await page.reload();
      await settled(page);
      await expect(viewCount(page)).toHaveText("閲覧 3");

      // 作者でない人 (未ログイン) には出ない。置き場は空のまま隠れている。
      const visitor = await openAsVisitor(browser, path);
      await settled(visitor);
      await expect(viewCount(visitor)).toBeHidden();
      await expect(viewCount(visitor)).toHaveText("");
      expect((await callViewApi(visitor, id, "GET")).status).toBe(401);

      // 配られる HTML そのものに数が無い (共有キャッシュに載るのはこれ)。
      const html = await (
        await visitor.request.get(`${WEB_ORIGIN}${path}`)
      ).text();
      expect(html).toContain('id="sketch-views"');
      expect(html).not.toMatch(/閲覧\s*\d/);

      await visitor.context().close();
    });
  }

  test("「情報」を開いたまま数が届いても、押すものは動かない (#727)", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 閲覧数 位置", "public");
    // 版を 2 つにして「履歴」を出す。
    await typeIntoEditor(page, "function draw() { background(20); }");
    await saveAgain(page);
    // 区切りが付くまで、作品ページの履歴に 2 つ目の版は並ばない (#679)。
    await waitForSeal(page, id);

    // 閲覧数の応答を、こちらが離すまで止めておく。
    let release = (): void => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(`**/api/sketches/${id}/view`, async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      await held;
      await route.fallback();
    });

    await page.goto(`/@${FAKE_VIEWER.login}/${id}`);
    await settled(page);
    const panel = await openInfoPanel(page);
    const targets = [
      "#sketch-history-open",
      "#sketch-gist",
      "#sketch-danger .menu-item",
    ];
    for (const selector of targets) {
      await expect(panel.locator(selector).first(), selector).toBeVisible();
    }
    const tops = () =>
      Promise.all(
        targets.map(async (selector) => {
          const box = await panel.locator(selector).first().boundingBox();
          if (box === null) throw new Error(`${selector} が描かれていません`);
          return box.y;
        })
      );
    const before = await tops();

    release();
    await expect(viewCount(page)).toHaveText("閲覧 0");
    expect(await tops()).toEqual(before);
  });

  test("作者でない人には、ログインしていても出ない", async ({ page }) => {
    await openEditor(page);
    await login(page);

    await page.goto(FOREIGN_PATH);
    await settled(page);

    // この作品には種が閲覧数を置いてある。数はあるのに、出ない。
    await expect(viewCount(page)).toBeHidden();
    await expect(viewCount(page)).toHaveText("");

    // API も、他人の作品は「無い」と答える (数があることも漏らさない)。
    const api = await callViewApi(page, FOREIGN_ID, "GET");
    expect(api.status).toBe(404);
    expect(api.body).not.toContain(FOREIGN_VIEWS);

    const html = await (await page.request.get(FOREIGN_PATH)).text();
    expect(html).not.toContain(FOREIGN_VIEWS);
  });

  test("未ログインの人には出ず、API は 401", async ({ page }) => {
    await page.goto(FOREIGN_PATH);
    await settled(page);

    await expect(viewCount(page)).toBeHidden();
    const api = await callViewApi(page, FOREIGN_ID, "GET");
    expect(api.status).toBe(401);
    expect(api.body).not.toContain(FOREIGN_VIEWS);
    expect(await page.content()).not.toContain(FOREIGN_VIEWS);
  });
});
