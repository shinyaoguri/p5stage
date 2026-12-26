/**
 * 本体のページの CSP (#490 / ADR 0075)。
 *
 * E2E は `astro build` + `wrangler dev` で動くので、Astro の CSP とミドルウェアの仕上げが
 * 本番と同じ形で効く (`astro dev` では Astro の CSP は無効)。ここで確かめる約束:
 *
 * - 本体のページには CSP のヘッダーが付き、実行時の部分 (frame-src の実行 iframe・
 *   frame-ancestors・nonce) が入っている。API の JSON には付けない
 * - 画面の種類ごとに開いて、**CSP の違反が 1 件も出ない** (先読みのインラインスクリプト・
 *   束ねたスクリプト・Monaco のワーカーとスタイル・実行 iframe・サムネイル)
 *
 * 違反はページに `securitypolicyviolation` の聞き手を先に仕込んで集める。コンソールの
 * 文言はブラウザごとに違うので頼らない。
 */

import { expect, type Page, test } from "@playwright/test";

import { expectGeneration, openEditor, typeIntoEditor } from "./helpers";
import { ASSETS_ORIGIN, PREVIEW_ORIGIN } from "./origins";
import { createStudioAsHost } from "./studio-helpers";

const AUTHOR = "e2e-author";
const PUBLIC_ID = "E2EPublicSketch0";
const ASSET_SKETCH_ID = "E2EAssetSketch01";

interface Violation {
  directive: string;
  blocked: string;
  source: string;
}

/** 以降に開くページで起きた CSP の違反を集め始める。 */
async function collectViolations(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const store: unknown[] = [];
    (window as unknown as { __cspViolations: unknown[] }).__cspViolations =
      store;
    document.addEventListener("securitypolicyviolation", (event) => {
      store.push({
        directive: event.effectiveDirective,
        blocked: event.blockedURI,
        source: `${event.sourceFile}:${event.lineNumber}`,
      });
    });
  });
}

async function violations(page: Page): Promise<Violation[]> {
  return page.evaluate(
    () =>
      (window as unknown as { __cspViolations?: Violation[] })
        .__cspViolations ?? []
  );
}

/** 開いて落ち着くまで待ち、違反が無いことを確かめる。 */
async function expectNoViolationsAt(page: Page, path: string): Promise<void> {
  const response = await page.goto(path);
  expect(response?.headers()["content-security-policy"], path).toBeDefined();
  await page.waitForLoadState("networkidle");
  expect(await violations(page), path).toEqual([]);
}

test.describe("本体のページの CSP", () => {
  test("ページには実行時の部分まで入った CSP が付き、API には付かない", async ({
    page,
  }) => {
    const response = await page.goto("/explore");
    const header = response?.headers()["content-security-policy"] ?? "";
    expect(header).toContain(`frame-src 'self' ${PREVIEW_ORIGIN}`);
    expect(header).toContain("https://www.youtube-nocookie.com");
    expect(header).toContain("frame-ancestors 'none'");
    expect(header).toMatch(/script-src [^;]*'nonce-[A-Za-z0-9+/=]+'/);
    expect(header).toMatch(/img-src [^;]*http:\/\/127\.0\.0\.1:\d+/);
    expect(header).toContain(ASSETS_ORIGIN);

    // nonce は応答ごとに変わる (同じ値を使い回さない)。
    const again = await page.goto("/explore");
    const nonce = (value: string) => /'nonce-([^']+)'/.exec(value)?.[1];
    expect(nonce(again?.headers()["content-security-policy"] ?? "")).not.toBe(
      nonce(header)
    );

    const api = await page.request.get("/api/auth/session");
    expect(api.headers()["content-security-policy"]).toBeUndefined();
  });

  test("未ログインで開く画面で違反が出ない", async ({ page }) => {
    await collectViolations(page);
    for (const path of [
      "/",
      "/explore",
      `/@${AUTHOR}`,
      `/@${AUTHOR}/${PUBLIC_ID}`,
      `/@${AUTHOR}/${ASSET_SKETCH_ID}`,
      "/search?q=" + encodeURIComponent("公開スケッチ"),
      "/terms",
      "/privacy",
      "/sponsor",
      "/no-such-page",
    ]) {
      await expectNoViolationsAt(page, path);
    }
  });

  test("エディタで実行し、補完を出しても違反が出ない", async ({ page }) => {
    await collectViolations(page);
    await openEditor(page);
    // 実行 iframe (別オリジン) が描き、Monaco のワーカーとスタイルが動いている。
    await expectGeneration(page, 1);
    // 補完は型定義を言語サービスのワーカーへ渡して引く (completion.spec.ts と同じ打ち方)。
    await typeIntoEditor(page, "createCan");
    await expect(
      page.locator(".suggest-widget.visible .monaco-list-row").first()
    ).toBeVisible();
    expect(await violations(page)).toEqual([]);
  });

  test("ログインして開く画面 (管理・スタジオ) で違反が出ない", async ({
    page,
  }) => {
    // 説明の埋め込みは外のホストから読む。E2E では外へ出さない。
    await page.route(
      /^https:\/\/(i\.gyazo\.com|www\.youtube-nocookie\.com)\//,
      (route) => route.abort()
    );
    await collectViolations(page);
    const studioId = await createStudioAsHost(page, {
      title: `E2E CSP ${Date.now()}`,
      description: "https://youtu.be/dQw4w9WgXcQ",
    });
    expect(await violations(page)).toEqual([]);
    await expectNoViolationsAt(page, `/studios/${studioId}`);
    await expectNoViolationsAt(page, `/studios/${studioId}/settings`);
    await expectNoViolationsAt(page, "/admin");
    await expectNoViolationsAt(page, "/admin/deployments");
  });
});
