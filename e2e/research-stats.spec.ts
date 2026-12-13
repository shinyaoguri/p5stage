/**
 * 研究用の統計の環境計測 (#825 / ADR 0126 決定 3・5・6・8)。
 *
 * 作品ページが「前面で連続 5 秒動いた表示につき 1 回」、受け口 (`apps/stats` を
 * `wrangler dev` で立てた本物 — `playwright.config.ts`) へ送ることを実ブラウザで確かめる。
 *
 * - 一般公開の作品ページは `{"v":1,"m":"view"}` だけを `text/plain` で送り、受け口が 204 で
 *   受ける (本体のオリジンからの送信として出どころの検査を通る)。Cookie と Referer は付けない
 * - 作品ページの CSP の `connect-src` にだけ受け口が入る。他のページには入らない (ADR 0075)
 * - 限定公開の作品・端末内の停止の印・Global Privacy Control・DNT・保存できない環境では送らない
 *
 * E2E はプライバシーポリシーの版を入れて回す (`e2e/legal.ts`)。版が `null` の間に送らない
 * ことは単体テスト (`apps/web/test/research-stats.test.ts`) が見る。
 */

import { expect, test, type Page, type Request } from "@playwright/test";

import { hasSketchCanvas } from "./helpers";
import { STATS_ORIGIN, WEB_ORIGIN } from "./origins";

const PUBLIC_PATH = "/@e2e-author/E2EPublicSketch0";
const UNLISTED_PATH = "/@e2e-author/E2EUnlistedSkt01";

/** `apps/web/src/lib/stats/research.ts` の `STATS_OPT_OUT_STORAGE_KEY` / `_VALUE` と組。 */
const OPT_OUT_KEY = "p5stage:stats-opt-out";
const OPT_OUT_VALUE = "1";

/** 作品が動いてから送るまでの長さ (`STATS_VIEW_DWELL_MS` と組)。 */
const DWELL_MS = 5_000;
/** 作品が動くまでの待ち。 */
const RENDER_WAIT_MS = 15_000;
/** 「送らない」を見るときに、送るはずの時刻からさらに待つ長さ。 */
const QUIET_MARGIN_MS = 2_000;
const BASE_TIMEOUT_MS = 30_000;

const VIEW_BODY = '{"v":1,"m":"view"}';

function isStatsRequest(request: Request): boolean {
  return request.url().startsWith(`${STATS_ORIGIN}/`);
}

/**
 * 環境計測 (`view`) の要求か。作品ページは制作過程の計測 (#826 —
 * `research-stats-process.spec.ts`) も同じ受け口へ送るので、本文で分ける。
 */
function isViewRequest(request: Request): boolean {
  return isStatsRequest(request) && request.postData() === VIEW_BODY;
}

/** そのページが受け口へ送った要求を集め続ける。 */
function collectStats(page: Page): Request[] {
  const sent: Request[] = [];
  page.on("request", (request) => {
    if (isStatsRequest(request)) sent.push(request);
  });
  return sent;
}

async function running(page: Page): Promise<void> {
  await expect
    .poll(() => hasSketchCanvas(page), {
      message: "作品が動きません",
      timeout: RENDER_WAIT_MS,
    })
    .toBe(true);
}

/** CSP の `connect-src` の値を並べる。 */
function connectSources(csp: string | undefined): string[] {
  const directive = (csp ?? "")
    .split(";")
    .map((part) => part.trim().split(/\s+/))
    .find(([name]) => name === "connect-src");
  return directive?.slice(1) ?? [];
}

test.describe("研究用の統計の環境計測", () => {
  test("一般公開の作品ページは、前面で 5 秒動いたら本文だけを 1 回送る", async ({
    page,
  }) => {
    test.setTimeout(BASE_TIMEOUT_MS + RENDER_WAIT_MS + DWELL_MS * 2);
    const sent = collectStats(page);
    const first = page.waitForRequest(isViewRequest, {
      timeout: RENDER_WAIT_MS + DWELL_MS + QUIET_MARGIN_MS,
    });

    const response = await page.goto(PUBLIC_PATH);
    // 受け口を足すのは、この作品ページの connect-src だけ。
    expect(
      connectSources(response?.headers()["content-security-policy"])
    ).toContain(STATS_ORIGIN);
    await expect(page.locator(".sketch-page")).toHaveAttribute(
      "data-stats-endpoint",
      `${STATS_ORIGIN}/v1/events`
    );
    await running(page);
    const startedAt = Date.now();

    const request = await first;
    // 動いてから 5 秒より前には送らない。
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(DWELL_MS - 1_000);
    expect(request.method()).toBe("POST");
    expect(request.url()).toBe(`${STATS_ORIGIN}/v1/events`);
    expect(request.postData()).toBe(VIEW_BODY);
    const headers = await request.allHeaders();
    expect(headers["content-type"]).toMatch(/^text\/plain/);
    expect(headers["origin"]).toBe(WEB_ORIGIN);
    expect(headers["referer"]).toBeUndefined();
    expect(headers["cookie"]).toBeUndefined();
    // 本物の受け口が受けた (本体のオリジンからの、検証を通る本文)。
    expect((await request.response())?.status()).toBe(204);

    // 表示につき 1 回。動き続けていても送り直さない。
    await page.waitForTimeout(DWELL_MS + QUIET_MARGIN_MS);
    expect(sent.filter(isViewRequest)).toHaveLength(1);
  });

  test("作品ページ以外の CSP には受け口を足さない", async ({ page }) => {
    const response = await page.goto("/");
    expect(
      connectSources(response?.headers()["content-security-policy"])
    ).not.toContain(STATS_ORIGIN);
  });

  test("限定公開の作品ページは送り先を持たず、送らない", async ({ page }) => {
    test.setTimeout(BASE_TIMEOUT_MS + RENDER_WAIT_MS + DWELL_MS);
    const sent = collectStats(page);
    const response = await page.goto(UNLISTED_PATH);
    expect(
      connectSources(response?.headers()["content-security-policy"])
    ).not.toContain(STATS_ORIGIN);
    await expect(page.locator(".sketch-page")).not.toHaveAttribute(
      "data-stats-endpoint",
      /.*/
    );
    await running(page);
    await page.waitForTimeout(DWELL_MS + QUIET_MARGIN_MS);
    expect(sent).toEqual([]);
  });

  const stops: {
    name: string;
    init: (mark: { key: string; value: string }) => void;
  }[] = [
    {
      name: "端末内の停止の印",
      init: ({ key, value }) => window.localStorage.setItem(key, value),
    },
    {
      name: "Global Privacy Control",
      init: () =>
        Object.defineProperty(Navigator.prototype, "globalPrivacyControl", {
          get: () => true,
          configurable: true,
        }),
    },
    {
      name: "DNT",
      init: () =>
        Object.defineProperty(Navigator.prototype, "doNotTrack", {
          get: () => "1",
          configurable: true,
        }),
    },
    {
      name: "保存できない環境",
      init: () => {
        Storage.prototype.setItem = () => {
          throw new DOMException("blocked", "QuotaExceededError");
        };
      },
    },
  ];

  for (const stop of stops) {
    test(`${stop.name}では、一般公開の作品でも送らない`, async ({ page }) => {
      test.setTimeout(BASE_TIMEOUT_MS + RENDER_WAIT_MS + DWELL_MS);
      await page.addInitScript(stop.init, {
        key: OPT_OUT_KEY,
        value: OPT_OUT_VALUE,
      });
      const sent = collectStats(page);
      await page.goto(PUBLIC_PATH);
      // 送り先はある (止めたのはブラウザの側)。
      await expect(page.locator(".sketch-page")).toHaveAttribute(
        "data-stats-endpoint",
        `${STATS_ORIGIN}/v1/events`
      );
      await running(page);
      await page.waitForTimeout(DWELL_MS + QUIET_MARGIN_MS);
      expect(sent).toEqual([]);
    });
  }
});
