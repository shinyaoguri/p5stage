/**
 * 本人のスケッチをエディタに当てる (#491 / ADR 0491)。
 *
 * どれを当て、いつ尋ねるかの組み合わせは単体テスト (editor-sketch.test.ts) が持つ。ここで見るのは、実際の
 * ブラウザ・CSP・サーバーを通さないと分からないこと:
 *
 * - 初めての 1 つを作り、作品にすると、別の作品と別の端末のエディタにも効く
 * - スクリプトは、端末ごとに中身を見て答えるまで動かない。CSP がそれを通すのは `/edit` だけ
 * - 派生しただけの作品は効かない
 * - `/edit?safe` は、当てないだけでなく CSP の時点で動かせない
 * - 提供していない環境では、入口も API も CSP の例外も無い
 */

import { expect, test, type Page } from "@playwright/test";

import { FAKE_LOGIN_COOKIE } from "./fake-github/viewer";
import {
  addFile,
  answerConfirm,
  confirmDialog,
  expectGeneration,
  fileTab,
  login,
  openAccountMenu,
  openEditor,
  openFile,
  openInspector,
  replaceEditorContent,
  saveNewSketch,
  startFreshSketch,
  useFreshViewer,
} from "./helpers";
import { FAKE_GITHUB_ORIGIN } from "./origins";

const CSS = ".file-tab { letter-spacing: 7px; }";
/** 動いたことが外から見える印。`await` なのは、モジュールとして読まれていることも確かめるため。 */
const SCRIPT =
  "await null; document.documentElement.dataset.mine = String(Number(document.documentElement.dataset.mine ?? 0) + 1);";

const spacing = (page: Page) => page.locator("#file-tabs .file-tab").first();
const html = (page: Page) => page.locator("html");
const mine = (page: Page) => page.locator("html[data-mine]");
const banner = (page: Page) => page.locator("#backstage-banner");

/** ほかのテストの利用者のエディタを変えないよう、使い捨ての利用者で入る。 */
async function enter(page: Page): Promise<string> {
  const name = await useFreshViewer(page);
  await openEditor(page);
  await login(page);
  return name;
}

/** 入口から初めての 1 つを作り、作品にする。作品 ID を返す。 */
async function makeBackstage(page: Page): Promise<string> {
  await openInspector(page, "view");
  await page.locator("#backstage-open").click();
  await expect(fileTab(page, "editor.css")).toHaveAttribute(
    "aria-selected",
    "true"
  );
  await expectGeneration(page, 1);
  await replaceEditorContent(page, CSS);
  await openFile(page, "editor.js");
  await replaceEditorContent(page, SCRIPT);
  const chosen = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().endsWith("/api/users/me/editor")
  );
  const id = await saveNewSketch(page, "楽屋", "unlisted");
  expect((await chosen).status()).toBe(200);
  await openInspector(page, "work");
  await expect(page.locator("#backstage-stop")).toBeVisible();
  return id;
}

async function scriptSources(page: Page, path: string): Promise<string> {
  const response = await page.request.get(path);
  const header = response.headers()["content-security-policy"] ?? "";
  return /script-src ([^;]*)/.exec(header)?.[1] ?? "";
}

test.describe("本人のスケッチをエディタに当てる", () => {
  test("作品にすると、別の作品と別の端末にも効き、スクリプトは端末ごとに答えるまで動かない", async ({
    page,
    browser,
  }) => {
    test.setTimeout(90_000);
    const name = await enter(page);
    const id = await makeBackstage(page);
    await expect(spacing(page)).toHaveCSS("letter-spacing", "7px");
    await expect(mine(page)).toHaveCount(0);

    // 別の作品でも CSS が効き、スクリプトは尋ねられる。
    await startFreshSketch(page);
    await expect(spacing(page)).toHaveCSS("letter-spacing", "7px");
    await banner(page).getByRole("button").click();
    await expect(confirmDialog(page).locator("pre")).toHaveText(SCRIPT);
    await answerConfirm(page, "動かす");
    await expect(html(page)).toHaveAttribute("data-mine", "1");
    await expect(banner(page)).toBeHidden();

    // 次からは尋ねずに動く。
    await startFreshSketch(page);
    await expect(html(page)).toHaveAttribute("data-mine", "1");
    await expect(banner(page)).toBeHidden();

    // 入口は、使っている作品を開く。
    await openInspector(page, "view");
    await page.locator("#backstage-open").click();
    await expect(page).toHaveURL(new RegExp(`sketch=${id}`));

    // 別の端末では CSS だけが効き、動かさないと答えると、もう尋ねられない。
    const context = await browser.newContext();
    await context.addCookies([
      { name: FAKE_LOGIN_COOKIE, value: name, url: FAKE_GITHUB_ORIGIN },
    ]);
    const other = await context.newPage();
    await openEditor(other);
    await login(other);
    await expect(spacing(other)).toHaveCSS("letter-spacing", "7px");
    await banner(other).getByRole("button").click();
    await answerConfirm(other, "動かさない");
    await expect(banner(other)).toBeHidden();
    await other.reload();
    await expectGeneration(other, 1);
    await expect(spacing(other)).toHaveCSS("letter-spacing", "7px");
    await expect(mine(other)).toHaveCount(0);
    await context.close();
  });

  test("エディタ用のファイルがあるだけの作品は当てず、使う・やめるを選べる", async ({
    page,
  }) => {
    await enter(page);
    await expect(page.locator("#backstage")).toBeHidden();
    await addFile(page, "editor.css");
    await replaceEditorContent(page, CSS);
    await saveNewSketch(page, "人の楽屋の派生", "unlisted");
    await expect(spacing(page)).toHaveCSS("letter-spacing", "normal");

    await openInspector(page, "work");
    await page.locator("#backstage-use").click();
    await expect(spacing(page)).toHaveCSS("letter-spacing", "7px");
    await page.locator("#backstage-stop").click();
    await expect(spacing(page)).toHaveCSS("letter-spacing", "normal");
    await expect(page.locator("#backstage-use")).toBeVisible();
    await page.reload();
    await expectGeneration(page, 1);
    await expect(spacing(page)).toHaveCSS("letter-spacing", "normal");
  });

  test("セーフモードでは当てず、CSP も通さない。抜けると戻る", async ({
    page,
  }) => {
    await enter(page);
    await makeBackstage(page);
    await page.locator("#backstage-script").click();
    await answerConfirm(page, "動かす");
    await expect(mine(page)).toHaveCount(1);

    await openAccountMenu(page);
    await page.locator("#safe-mode").click();
    await expect(page.locator("#safe-mode-banner")).toBeVisible();
    await expectGeneration(page, 1);
    await expect(spacing(page)).toHaveCSS("letter-spacing", "normal");
    await expect(mine(page)).toHaveCount(0);
    await page.locator("#safe-mode-exit").click();
    await expect(html(page)).toHaveAttribute("data-mine", "1");
    await expect(spacing(page)).toHaveCSS("letter-spacing", "7px");

    expect(await scriptSources(page, "/edit")).toContain("blob:");
    for (const path of ["/edit?safe", "/", "/explore", "/terms"])
      expect(await scriptSources(page, path), path).not.toContain("blob:");
  });

  test("提供していない環境には、入口も API も CSP の例外も無い", async ({
    page,
  }) => {
    await page.setExtraHTTPHeaders({ "X-Test-Environment": "production" });
    await openEditor(page);
    await openInspector(page, "view");
    await expect(page.locator("#more-settings")).toBeVisible();
    await expect(page.locator("#backstage-open")).toHaveCount(0);
    await expect(page.locator("#backstage")).toHaveCount(0);
    const headers = { "X-Test-Environment": "production" };
    const edit = await page.request.get("/edit", { headers });
    expect(edit.headers()["content-security-policy"]).not.toMatch(
      /script-src [^;]*blob:/
    );
    const api = await page.request.get("/api/users/me/editor", { headers });
    expect(api.status()).toBe(404);
  });
});
