/**
 * 研究用の統計の停止の設定 (#827 の案 B / #853 — ADR 0126 決定 3・4)。
 *
 * プライバシーポリシーの「研究用の統計」の節で止め・再開し、それが作品ページの送信に効くことを
 * 実ブラウザで確かめる。送信の細部 (本文・ヘッダー・CSP) は `research-stats.spec.ts` が見る。
 *
 * - 節で止める → 一般公開の作品ページから送らない。再開する → 送る
 * - GPC / DNT・保存できない環境では、止める操作を出さずに理由を出す
 * - 作品情報のパネルの「研究用の統計について」とフッターから節へ辿れる
 * - 止めても作品ページの操作は同じ (ADR 0126 決定 4)
 * - ポリシーのページは受け口へ何も送らず、CSP に受け口を足さない (ADR 0075)
 */

import {
  expect,
  test,
  type Browser,
  type Page,
  type Request,
} from "@playwright/test";

import { hasSketchCanvas, openInfoPanel } from "./helpers";
import { STATS_ORIGIN, WEB_ORIGIN } from "./origins";

const PUBLIC_PATH = "/@e2e-author/E2EPublicSketch0";
const POLICY_PATH = "/privacy#research-stats";
const VIEW_BODY = '{"v":1,"m":"view"}';

/** 作品が動いてから送るまでの長さ (`STATS_VIEW_DWELL_MS` と組)。 */
const DWELL_MS = 5_000;
const RENDER_WAIT_MS = 15_000;
const QUIET_MARGIN_MS = 2_000;
const BASE_TIMEOUT_MS = 30_000;

function isStatsRequest(request: Request): boolean {
  return request.url().startsWith(`${STATS_ORIGIN}/`);
}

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

function connectSources(csp: string | undefined): string[] {
  const directive = (csp ?? "")
    .split(";")
    .map((part) => part.trim().split(/\s+/))
    .find(([name]) => name === "connect-src");
  return directive?.slice(1) ?? [];
}

/** 作品ページを開いて動かし、送るはずの時刻を過ぎるまで待って、送った要求を返す。 */
async function viewAndWait(page: Page): Promise<Request[]> {
  const sent = collectStats(page);
  await page.goto(PUBLIC_PATH);
  await running(page);
  await page.waitForTimeout(DWELL_MS + QUIET_MARGIN_MS);
  return sent;
}

test.describe("研究用の統計の停止の設定", () => {
  test("節で止めると作品ページから送らず、再開すると送る", async ({ page }) => {
    test.setTimeout(BASE_TIMEOUT_MS + (RENDER_WAIT_MS + DWELL_MS) * 2);
    const policySent = collectStats(page);

    const response = await page.goto(POLICY_PATH);
    // ポリシーのページは受け口を CSP に足さない (操作は端末内の印を書くだけ)。
    expect(
      connectSources(response?.headers()["content-security-policy"])
    ).not.toContain(STATS_ORIGIN);
    const control = page.locator("#research-stats-control");
    await expect(page.locator("#research-stats-nojs")).toBeHidden();
    await expect(
      control.getByText("このブラウザから、研究用の件数を送っています。")
    ).toBeVisible();
    await expect(page.locator("#research-stats-resume")).toBeHidden();

    // 止める: 再開の操作に移り、取り除けないことを伝える。読み直しても止めたまま。
    await page.locator("#research-stats-stop").click();
    await expect(page.locator("#research-stats-stop")).toBeHidden();
    await expect(page.locator("#research-stats-resume")).toBeFocused();
    await expect(
      control.getByText("すでに集計した件数からは取り除けません")
    ).toBeVisible();
    await page.reload();
    await expect(page.locator("#research-stats-resume")).toBeVisible();
    expect(policySent).toEqual([]);

    expect(await viewAndWait(page)).toEqual([]);

    // 再開する: 作品ページが送る。
    await page.goto(POLICY_PATH);
    await page.locator("#research-stats-resume").click();
    await expect(page.locator("#research-stats-stop")).toBeVisible();
    await expect(page.locator("#research-stats-stop")).toBeFocused();
    expect(policySent).toEqual([]);

    const sent = await viewAndWait(page);
    expect(sent.map((request) => request.postData())).toContain(VIEW_BODY);
  });

  const reasons: {
    name: string;
    text: string;
    init: () => void;
  }[] = [
    {
      name: "Global Privacy Control",
      text: "Global Privacy Control / Do Not Track",
      init: () =>
        Object.defineProperty(Navigator.prototype, "globalPrivacyControl", {
          get: () => true,
          configurable: true,
        }),
    },
    {
      name: "DNT",
      text: "Global Privacy Control / Do Not Track",
      init: () =>
        Object.defineProperty(Navigator.prototype, "doNotTrack", {
          get: () => "1",
          configurable: true,
        }),
    },
    {
      name: "保存できない環境",
      text: "このブラウザは設定を保存できないため、送っていません。",
      init: () => {
        Storage.prototype.setItem = () => {
          throw new DOMException("blocked", "QuotaExceededError");
        };
      },
    },
  ];

  for (const reason of reasons) {
    test(`${reason.name}では、止める操作を出さずに理由を出す`, async ({
      page,
    }) => {
      await page.addInitScript(reason.init);
      await page.goto(POLICY_PATH);
      const control = page.locator("#research-stats-control");
      await expect(control.getByText(reason.text)).toBeVisible();
      await expect(page.locator("#research-stats-stop")).toBeHidden();
      await expect(page.locator("#research-stats-resume")).toBeHidden();
      await expect(
        control.getByText("このブラウザから、研究用の件数を送っています。")
      ).toBeHidden();
      // 止めても変わらないことは、どの状態でも書いてある。
      await expect(
        page.getByText("止めても、作品の見え方や使える機能は変わりません。")
      ).toBeVisible();
    });
  }

  test("作品情報のパネルとフッターから節へ辿れる", async ({ page }) => {
    await page.goto(PUBLIC_PATH);
    await openInfoPanel(page);
    const entry = page.locator("#sketch-research-stats");
    await expect(entry).toBeVisible();
    await expect(entry).toHaveText(/研究用の統計について/);
    await expect(entry).toHaveAttribute("href", "/privacy#research-stats");
    // 鑑賞を途切れさせないよう別の窓で開く。
    await expect(entry).toHaveAttribute("target", "_blank");
    const [policy] = await Promise.all([
      page.context().waitForEvent("page"),
      entry.click(),
    ]);
    await policy.waitForLoadState();
    expect(new URL(policy.url()).hash).toBe("#research-stats");
    await expect(policy.locator("#research-stats-heading")).toBeInViewport();
    await policy.close();

    await page.goto("/explore");
    await page.locator("footer.site-footer #site-footer-privacy").click();
    await expect(page).toHaveURL((url) => url.pathname === "/privacy");
    await expect(page.locator("#research-stats-heading")).toHaveText(
      /研究用の統計$/
    );
  });

  test("止めても作品ページの操作は変わらない", async ({ browser }) => {
    test.setTimeout(BASE_TIMEOUT_MS + RENDER_WAIT_MS * 2);
    const sending = await controlsOnSketchPage(browser, false);
    const optedOut = await controlsOnSketchPage(browser, true);
    expect(sending.length).toBeGreaterThan(0);
    expect(optedOut).toEqual(sending);
  });
});

/**
 * 作品ページで見えている操作 (帯と作品情報のパネルの、id を持つボタンとリンク) を並べる。
 * `optedOut` なら、先にポリシーの節で止めておく。
 */
async function controlsOnSketchPage(
  browser: Browser,
  optedOut: boolean
): Promise<string[]> {
  const context = await browser.newContext({ baseURL: WEB_ORIGIN });
  try {
    const page = await context.newPage();
    if (optedOut) {
      await page.goto(POLICY_PATH);
      await page.locator("#research-stats-stop").click();
      await expect(page.locator("#research-stats-resume")).toBeVisible();
    }
    await page.goto(PUBLIC_PATH);
    await running(page);
    await openInfoPanel(page);
    return await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>("button[id], a[id]"))
        .filter((el) => el.checkVisibility())
        .map((el) => `${el.id}:${el.textContent?.trim() ?? ""}`)
        .sort()
    );
  } finally {
    await context.close();
  }
}
