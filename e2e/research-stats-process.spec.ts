/**
 * 研究用の統計の制作過程の計測 (#826 / ADR 0126 決定 5)。
 *
 * 一般公開の作品ページで、コードを開く・過去の版を選ぶのそれぞれについて、
 * 「その操作ができた表示」(`available`) と「その表示での最初の明示操作」(`used`) を 1 表示に
 * つき最大 1 回ずつ、受け口 (`apps/stats` を `wrangler dev` で立てた本物) へ送ることを
 * 実ブラウザで確かめる。送り方と停止の判定は環境計測 (`research-stats.spec.ts`) と同じ。
 *
 * - `?view=` の指定でコードが出ていること・「最新へ」で戻す操作は数えない
 * - ログイン中の人の表示は件数に入れない (ADR 0815。操作の記録は `research-log.spec.ts`)
 * - 限定公開・端末内の停止の印・Global Privacy Control・前面か分からないときは 1 件も送らない
 *
 * 「前面で 5 秒」の環境計測 (`{"v":1,"m":"view"}`) は別の計測なので、ここでは数えから外す。
 */

import { expect, test, type Page, type Request } from "@playwright/test";

import { FAKE_VIEWER } from "./fake-github/viewer";
import {
  hasSketchCanvas,
  login,
  openEditor,
  saveAgain,
  saveNewSketch,
  typeIntoEditor,
  waitForSeal,
} from "./helpers";
import { STATS_ORIGIN, WEB_ORIGIN } from "./origins";

const PUBLIC_PATH = "/@e2e-author/E2EPublicSketch0";
const UNLISTED_PATH = "/@e2e-author/E2EUnlistedSkt01";

/** `apps/web/src/lib/stats/research.ts` の `STATS_OPT_OUT_STORAGE_KEY` / `_VALUE` と組。 */
const OPT_OUT_KEY = "p5stage:stats-opt-out";
const OPT_OUT_VALUE = "1";
/** コードの出し入れを覚えていた頃のキー (ADR 1181 で使わなくした)。 */
const OLD_VIEW_MODE_KEY = "p5stage:sketch-view-mode";

/** 作品が動くまでの待ち。 */
const RENDER_WAIT_MS = 15_000;
/** 「送らない」を見るときに、操作の後に待つ長さ。 */
const QUIET_MS = 1_500;

const CODE_AVAILABLE = '{"v":1,"m":"code","e":"available"}';
const CODE_USED = '{"v":1,"m":"code","e":"used"}';
const REVISION_AVAILABLE = '{"v":1,"m":"revision","e":"available"}';
const REVISION_USED = '{"v":1,"m":"revision","e":"used"}';
const EDITOR_AVAILABLE = '{"v":1,"m":"editor","e":"available"}';
const EDITOR_USED = '{"v":1,"m":"editor","e":"used"}';

function isStatsRequest(request: Request): boolean {
  return request.url().startsWith(`${STATS_ORIGIN}/`);
}

/** 制作過程の計測の要求か (環境計測 `view` を除く)。 */
function isProcessRequest(request: Request): boolean {
  return isStatsRequest(request) && /"e":/.test(request.postData() ?? "");
}

/** そのページが受け口へ送った制作過程の計測の本文を、送った順に集め続ける。 */
function collectProcess(page: Page): Request[] {
  const sent: Request[] = [];
  page.on("request", (request) => {
    if (isProcessRequest(request)) sent.push(request);
  });
  return sent;
}

function bodies(sent: readonly Request[]): (string | null)[] {
  return sent.map((request) => request.postData());
}

function count(sent: readonly Request[], body: string): number {
  return bodies(sent).filter((value) => value === body).length;
}

async function running(page: Page): Promise<void> {
  await expect
    .poll(() => hasSketchCanvas(page), {
      message: "作品が動きません",
      timeout: RENDER_WAIT_MS,
    })
    .toBe(true);
}

/** 1 行で書ける形 (Monaco の自動補完と喧嘩しない — helpers.ts)。 */
function sketchCode(marker: string): string {
  return `function setup(){ createCanvas(120,120); background(20); noLoop(); createDiv('${marker}').id('marker'); }`;
}

/** 版が 2 つある作者の作品を作る (`revision-scrub.spec.ts` と同じ作り方)。ログインしたまま返す。 */
async function ownSketchWithHistory(page: Page, title: string) {
  await openEditor(page);
  await login(page);
  await typeIntoEditor(page, sketchCode("PROCESS_V1"));
  const id = await saveNewSketch(page, title, "public");
  await typeIntoEditor(page, sketchCode("PROCESS_V2"));
  await saveAgain(page);
  await waitForSeal(page, id);
  return `/@${FAKE_VIEWER.login}/${id}`;
}

test.describe("研究用の統計の制作過程の計測", () => {
  test("コードを開ける表示で available を、最初にコードを出したときだけ used を送る", async ({
    page,
  }) => {
    const sent = collectProcess(page);
    const available = page.waitForRequest(
      (request) =>
        isStatsRequest(request) && request.postData() === CODE_AVAILABLE
    );
    await page.goto(PUBLIC_PATH);
    await running(page);

    // 開いた時点で、5 秒を待たずに送る。送り方は環境計測と同じ。
    const request = await available;
    expect(request.method()).toBe("POST");
    expect(request.url()).toBe(`${STATS_ORIGIN}/v1/events`);
    const headers = await request.allHeaders();
    expect(headers["content-type"]).toMatch(/^text\/plain/);
    expect(headers["origin"]).toBe(WEB_ORIGIN);
    expect(headers["referer"]).toBeUndefined();
    expect(headers["cookie"]).toBeUndefined();
    expect((await request.response())?.status()).toBe(204);

    // 押すまでは used を送らない。
    await page.waitForTimeout(QUIET_MS);
    expect(count(sent, CODE_USED)).toBe(0);

    const used = page.waitForRequest(
      (request) => isStatsRequest(request) && request.postData() === CODE_USED
    );
    await page.locator("#view-code").click();
    await expect(page.locator(".sketch-page")).toHaveAttribute(
      "data-view",
      "overlay"
    );
    expect((await (await used).response())?.status()).toBe(204);

    // 隠して出し直しても、キーで切り替えても、同じ表示では送り直さない。
    await page.locator("#view-code").click();
    await page.locator("#view-code").click();
    await page.keyboard.press("Control+Backslash");
    await page.keyboard.press("Control+Backslash");
    await page.waitForTimeout(QUIET_MS);
    expect(count(sent, CODE_AVAILABLE)).toBe(1);
    expect(count(sent, CODE_USED)).toBe(1);
    // 未ログインの人はエディタを開けない。
    expect(count(sent, EDITOR_AVAILABLE)).toBe(0);
    expect(count(sent, EDITOR_USED)).toBe(0);
  });

  test("前の版が覚えた「コードを出す」が残っていても作品だけで始まり、自分で出したときに used を送る", async ({
    page,
  }) => {
    await page.addInitScript(
      (key) => window.localStorage.setItem(key, "overlay"),
      OLD_VIEW_MODE_KEY
    );
    const sent = collectProcess(page);
    await page.goto(PUBLIC_PATH);
    await running(page);
    await expect(page.locator(".sketch-page")).toHaveAttribute(
      "data-view",
      "work"
    );
    await expect.poll(() => count(sent, CODE_AVAILABLE)).toBe(1);
    await page.waitForTimeout(QUIET_MS);
    expect(count(sent, CODE_USED)).toBe(0);

    await page.locator("#view-code").click();
    await expect.poll(() => count(sent, CODE_USED)).toBe(1);
    expect(count(sent, CODE_AVAILABLE)).toBe(1);
  });

  test("URL の ?view= でコードが出ていても、used は送らない", async ({
    page,
  }) => {
    const sent = collectProcess(page);
    await page.goto(`${PUBLIC_PATH}?view=overlay`);
    await running(page);
    await expect(page.locator(".sketch-page")).toHaveAttribute(
      "data-view",
      "overlay"
    );
    await expect.poll(() => count(sent, CODE_AVAILABLE)).toBe(1);
    await page.waitForTimeout(QUIET_MS);
    expect(count(sent, CODE_USED)).toBe(0);

    // 隠すのはコードを開く操作ではない。そこから出し直したら、それが最初の明示操作。
    await page.locator("#view-code").click();
    await page.waitForTimeout(QUIET_MS);
    expect(count(sent, CODE_USED)).toBe(0);
    await page.locator("#view-code").click();
    await expect.poll(() => count(sent, CODE_USED)).toBe(1);
  });

  test("ログイン中の人の表示は、件数に入れない (操作の記録の側に残す — ADR 0815)", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const path = await ownSketchWithHistory(page, "制作過程の計測の作品");

    const sent = collectProcess(page);
    await page.goto(path);
    await expect(page.locator("#sketch-edit-link")).toBeVisible();
    await page.locator("#view-code").click();
    await page.locator(".sketch-scrub-range").focus();
    await page.keyboard.press("ArrowLeft");
    await expect(page).toHaveURL(/\?rev=/);
    await page.waitForTimeout(QUIET_MS);
    expect(sent).toEqual([]);
  });

  test("ページを離れるときに、その表示の要約を 1 件だけ送る", async ({
    page,
    request,
  }) => {
    // 離れる間の要求は Playwright から見えないので、ページの中で `fetch` に渡った本文を控える。
    const KEY = "e2e:page-summaries";
    await page.addInitScript((key) => {
      const original = window.fetch;
      window.fetch = (input, init) => {
        if (typeof init?.body === "string" && init.body.includes('"page"')) {
          const kept = sessionStorage.getItem(key) ?? "";
          sessionStorage.setItem(key, `${kept}${init.body}\n`);
        }
        return original(input, init);
      };
    }, KEY);
    const summaries = () =>
      page.evaluate((key) => sessionStorage.getItem(key), KEY);

    await page.goto(PUBLIC_PATH);
    await running(page);
    await page.locator("#view-code").click();
    await page.waitForTimeout(QUIET_MS);
    expect(await summaries()).toBeNull();

    await page.goto("/");
    const [body, ...rest] = (await summaries())?.trimEnd().split("\n") ?? [];
    expect(rest).toEqual([]);
    const { m, s } = JSON.parse(body ?? "{}") as {
      m: string;
      s: Record<string, string>;
    };
    expect(m).toBe("page");
    expect(s).toMatchObject({
      entry: "plain",
      code: "used",
      revision: "unused",
      moves: "none",
      past: "none",
    });
    expect(s.work).not.toBe("none");
    expect(s.sourceCode).not.toBe("none");

    // 同じ本文を、本物の受け口が受け取る。
    const response = await request.post(`${STATS_ORIGIN}/v1/events`, {
      headers: { "Content-Type": "text/plain", Origin: WEB_ORIGIN },
      data: body,
    });
    expect(response.status()).toBe(204);
  });

  test("過去の版は、つまみで選んだときだけ used を送る。「最新へ」と「戻る」は数えない", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const path = await ownSketchWithHistory(page, "過去の版の計測の作品");
    await page.context().clearCookies();

    const sent = collectProcess(page);
    await page.goto(path);
    await expect.poll(() => count(sent, REVISION_AVAILABLE)).toBe(1);
    const scrubber = page.locator(".sketch-scrub-range");
    await scrubber.focus();
    await page.keyboard.press("ArrowLeft");
    await expect(page).toHaveURL(/\?rev=/);
    await expect.poll(() => count(sent, REVISION_USED)).toBe(1);
    // 最新へ戻して選び直しても送り直さない。
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowLeft");
    await expect(page).toHaveURL(/\?rev=/);
    await page.waitForTimeout(QUIET_MS);
    expect(count(sent, REVISION_USED)).toBe(1);

    sent.length = 0;
    await page.goto(page.url());
    await expect(page.locator("#sketch-past")).toBeVisible();
    await expect.poll(() => count(sent, REVISION_AVAILABLE)).toBe(1);
    await page.locator("#sketch-past-latest").click();
    await expect(page).toHaveURL(`${WEB_ORIGIN}${path}`);
    // 「戻る」で過去の版へ戻るのも選んだことにしない。
    await page.evaluate(() => window.history.back());
    await expect(page).toHaveURL(/\?rev=/);
    await page.waitForTimeout(QUIET_MS);
    expect(count(sent, REVISION_USED)).toBe(0);
  });

  test("限定公開の作品ページは、コードを開いても送らない", async ({ page }) => {
    const sent = collectProcess(page);
    await page.goto(UNLISTED_PATH);
    await running(page);
    await page.locator("#view-code").click();
    await page.waitForTimeout(QUIET_MS);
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
      name: "保存できない環境",
      init: () => {
        Storage.prototype.setItem = () => {
          throw new DOMException("blocked", "QuotaExceededError");
        };
      },
    },
    {
      name: "前面か分からない環境",
      init: () =>
        Object.defineProperty(Document.prototype, "visibilityState", {
          get: () => "prerender",
          configurable: true,
        }),
    },
  ];

  for (const stop of stops) {
    test(`${stop.name}では、コードを開いても送らない`, async ({ page }) => {
      await page.addInitScript(stop.init, {
        key: OPT_OUT_KEY,
        value: OPT_OUT_VALUE,
      });
      const sent = collectProcess(page);
      await page.goto(PUBLIC_PATH);
      // 送り先はある (止めたのはブラウザの側)。
      await expect(page.locator(".sketch-page")).toHaveAttribute(
        "data-stats-endpoint",
        `${STATS_ORIGIN}/v1/events`
      );
      await running(page);
      await page.locator("#view-code").click();
      await page.waitForTimeout(QUIET_MS);
      expect(sent).toEqual([]);
    });
  }
});
