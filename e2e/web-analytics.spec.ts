/**
 * 運営用の Cloudflare Web Analytics (#828 / ADR 0126 決定 1・2・8)。
 *
 * 本番の `/` と `/explore` の通常表示にだけビーコンを読み込むことを、実ブラウザで確かめる。
 *
 * - 対象のページだけで読み込み、そのページの CSP にだけビーコンの配信元 (`script-src`) と
 *   送信先 (`connect-src`) が入る (ADR 0075)
 * - クエリ・フラグメントが付いているとき、参照元に許可外のパスや値があるとき (招待・限定公開の
 *   作品からトップへ戻る経路・クエリ付きの一覧から移った直後・外のサイトのパス) は読み込まない
 * - ビーコンが送る本文とヘッダーに、URL の余計な値 (クエリ・フラグメント・許可外の参照元) と
 *   本体の Cookie が載らない
 *
 * **外へは出さない**。ビーコンの配信元はテストの中で `page.route` で差し替え、本物の代わりに
 * 「今の URL と参照元をそのまま送る」偽のビーコンを返す (本物は送る前にクエリとフラグメントを
 * 落とすが、それに頼らず、こちらで絞れていることを見る)。送信先も `page.route` で受けて 204 を
 * 返す。ほかのテストからも出ないよう、E2E のブラウザは外部の名前をどれも引けない
 * (`playwright.config.ts` / #787)。
 *
 * E2E はプライバシーポリシーの版 (`e2e/legal.ts`) とサイトのトークン (`e2e/web-analytics.ts`) を
 * 入れて回す。版が `null` の間・トークンが空のときに読み込まないことは単体テスト
 * (`apps/web/test/web-analytics.test.ts`) が見る。
 */

import { expect, test, type Page, type Request } from "@playwright/test";

import { WEB_ORIGIN } from "./origins";
import {
  E2E_WEB_ANALYTICS_TOKEN,
  WEB_ANALYTICS_SCRIPT_URL,
  WEB_ANALYTICS_SEND_ORIGIN,
} from "./web-analytics";

const SCRIPT_ORIGIN = new URL(WEB_ANALYTICS_SCRIPT_URL).origin;
const SEND_URL = `${WEB_ANALYTICS_SEND_ORIGIN}/cdn-cgi/rum`;

const UNLISTED_PATH = "/@e2e-author/E2EUnlistedSkt01";
const PUBLIC_PATH = "/@e2e-author/E2EPublicSketch0";
/** 招待の URL の形 (`/studios/<id>/join/<鍵>`)。鍵が合わなくても、その URL のページは開く。 */
const INVITE_PATH = "/studios/E2EStudioNoSuch01/join/e2e-secret-invite-key";

/**
 * 偽のビーコン。本物と同じく `data-cf-beacon` の設定を読み、送信先へ POST する。
 * 送るのは今の URL と参照元を**そのまま** (本物のようにクエリを落とさない)。
 */
const FAKE_BEACON = `(() => {
  const config = JSON.parse(document.currentScript.getAttribute("data-cf-beacon"));
  const send = (eventType) => {
    const body = JSON.stringify({
      eventType,
      location: window.location.href,
      referrer: document.referrer,
      siteToken: config.token,
    });
    navigator.sendBeacon(${JSON.stringify(SEND_URL)}, new Blob([body], { type: "text/plain" }));
  };
  send("load");
  window.addEventListener("pagehide", () => send("pagehide"));
})();`;

interface Beacon {
  eventType: string;
  location: string;
  referrer: string;
  siteToken: string;
}

interface Tracked {
  /** ビーコンの配信元へ取りに行った要求。 */
  scripts: Request[];
  /** 送信先へ送った要求。 */
  sent: Request[];
}

/** ビーコンの配信元と送信先を差し替え、要求を集め続ける。 */
async function track(page: Page): Promise<Tracked> {
  const tracked: Tracked = { scripts: [], sent: [] };
  await page.route(WEB_ANALYTICS_SCRIPT_URL, async (route) => {
    tracked.scripts.push(route.request());
    await route.fulfill({
      status: 200,
      contentType: "text/javascript",
      body: FAKE_BEACON,
    });
  });
  await page.route(`${WEB_ANALYTICS_SEND_ORIGIN}/**`, async (route) => {
    tracked.sent.push(route.request());
    await route.fulfill({ status: 204 });
  });
  // 配信元・送信先で CSP の違反が出たら集める (違反なら要求自体が出ない)。
  await page.addInitScript(() => {
    const store: string[] = [];
    (window as unknown as { __cspViolations: string[] }).__cspViolations =
      store;
    document.addEventListener("securitypolicyviolation", (event) => {
      store.push(`${event.effectiveDirective} ${event.blockedURI}`);
    });
  });
  return tracked;
}

async function violations(page: Page): Promise<string[]> {
  return page.evaluate(
    () =>
      (window as unknown as { __cspViolations?: string[] }).__cspViolations ??
      []
  );
}

function directive(csp: string | undefined, name: string): string[] {
  const found = (csp ?? "")
    .split(";")
    .map((part) => part.trim().split(/\s+/))
    .find(([key]) => key === name);
  return found?.slice(1) ?? [];
}

function beaconOf(request: Request): Beacon {
  return JSON.parse(request.postData() ?? "{}") as Beacon;
}

/** 落ち着くまで待ってから、ビーコンを取りに行っていないことを確かめる。 */
async function expectNotLoaded(
  page: Page,
  tracked: Tracked,
  label: string
): Promise<void> {
  await page.waitForLoadState("networkidle");
  expect(tracked.scripts, label).toEqual([]);
  expect(tracked.sent, label).toEqual([]);
  await expect(page.locator("script[data-cf-beacon]"), label).toHaveCount(0);
}

/** 送られたビーコン 1 件を待ち、本文とヘッダーに余計な値が無いことを確かめる。 */
async function expectCleanBeacon(
  tracked: Tracked,
  expected: { location: string; referrer: string }
): Promise<void> {
  await expect.poll(() => tracked.sent.length).toBeGreaterThan(0);
  const request = tracked.sent[0]!;
  expect(request.method()).toBe("POST");
  expect(beaconOf(request)).toEqual({
    eventType: "load",
    location: expected.location,
    referrer: expected.referrer,
    siteToken: E2E_WEB_ANALYTICS_TOKEN,
  });
  const headers = await request.allHeaders();
  // 本体の Cookie は別サイトへは届かない。
  expect(headers.cookie).toBeUndefined();
  // 参照元のヘッダーは、付いてもオリジンだけ (パス・クエリを載せない)。
  if (headers.referer !== undefined) {
    expect(headers.referer).toBe(`${WEB_ORIGIN}/`);
  }
  // 配信元からの取得には参照元を付けない。
  for (const script of tracked.scripts) {
    expect((await script.allHeaders()).referer).toBeUndefined();
  }
}

test.describe("運営用の Web Analytics", () => {
  test.beforeEach(async ({ context }) => {
    // 本体の Cookie がビーコンに載らないことを見るため、本体に 1 つ置いておく。
    await context.addCookies([
      { name: "e2e-wa-probe", value: "secret", url: WEB_ORIGIN },
    ]);
  });

  test("/ を直接開くと読み込み、CSP には配信元と送信先が入る", async ({
    page,
  }) => {
    const tracked = await track(page);
    const response = await page.goto("/");
    const csp = response?.headers()["content-security-policy"];
    expect(directive(csp, "script-src")).toContain(SCRIPT_ORIGIN);
    expect(directive(csp, "connect-src")).toContain(WEB_ANALYTICS_SEND_ORIGIN);

    await expectCleanBeacon(tracked, {
      location: `${WEB_ORIGIN}/`,
      referrer: "",
    });
    expect(tracked.scripts).toHaveLength(1);
    // 履歴の書き換えを追わない設定で読み込む。
    const config = await page
      .locator("script[data-cf-beacon]")
      .getAttribute("data-cf-beacon");
    expect(JSON.parse(config ?? "{}")).toEqual({
      token: E2E_WEB_ANALYTICS_TOKEN,
      spa: false,
    });
    expect(await violations(page)).toEqual([]);
  });

  test("/ から /explore へ進むと、/explore でも読み込む (参照元は /)", async ({
    page,
  }) => {
    await page.goto("/");
    const tracked = await track(page);
    await page.locator('.actions a[href="/explore"]').click();
    await page.waitForURL(`${WEB_ORIGIN}/explore`);
    await expectCleanBeacon(tracked, {
      location: `${WEB_ORIGIN}/explore`,
      referrer: `${WEB_ORIGIN}/`,
    });
    expect(await violations(page)).toEqual([]);
  });

  test("ほかのページ・クエリ付きでは読み込まず、CSP にも足さない", async ({
    page,
  }) => {
    const tracked = await track(page);
    for (const path of [
      "/explore?sort=live",
      "/?from=e2e-query",
      "/explore/studios",
      "/search?q=" + encodeURIComponent("公開スケッチ"),
      "/@e2e-author",
      PUBLIC_PATH,
      UNLISTED_PATH,
      "/privacy",
    ]) {
      const response = await page.goto(path);
      const csp = response?.headers()["content-security-policy"];
      expect(directive(csp, "script-src"), path).not.toContain(SCRIPT_ORIGIN);
      expect(directive(csp, "connect-src"), path).not.toContain(
        WEB_ANALYTICS_SEND_ORIGIN
      );
      await expectNotLoaded(page, tracked, path);
    }
  });

  test("フラグメント付きでは読み込まない", async ({ page }) => {
    const tracked = await track(page);
    await page.goto("/#main");
    await expectNotLoaded(page, tracked, "/#main");
    await page.goto("/explore#e2e-fragment");
    await expectNotLoaded(page, tracked, "/explore#e2e-fragment");
  });

  test("招待・限定公開の作品・クエリ付きの一覧からトップへ戻ると読み込まない", async ({
    page,
  }) => {
    const tracked = await track(page);
    for (const from of [UNLISTED_PATH, INVITE_PATH, "/explore?sort=live"]) {
      await page.goto(from);
      // そのページから移る (参照元はそのページの URL になる)。
      await page.evaluate(() => {
        window.location.href = "/";
      });
      await page.waitForURL(`${WEB_ORIGIN}/`);
      expect(await page.evaluate(() => document.referrer), from).toBe(
        `${WEB_ORIGIN}${from}`
      );
      await expectNotLoaded(page, tracked, from);
    }
  });

  test("外のサイトから来たときは、参照元がオリジンだけのときに限る", async ({
    page,
  }) => {
    const tracked = await track(page);
    await page.goto("/", { referer: "https://example.com/blog/e2e-post" });
    await expectNotLoaded(page, tracked, "外のサイトのパス");

    await page.goto("/", { referer: "https://example.com/" });
    await expectCleanBeacon(tracked, {
      location: `${WEB_ORIGIN}/`,
      referrer: "https://example.com/",
    });
  });
});
