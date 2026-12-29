/**
 * 設定のパネルと `editor.json` を連動させる (#1585 / ADR 1585)。
 *
 * 重ね方・書き換え方・役目の決め方の組み合わせは単体テスト (setting-layers.test.ts) が持つ。ここで見るのは、
 * 本物のエディタとアカウントを通して、パネルとファイルが互いに映り、パネルで変えただけでは版が増えないこと。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  addFile,
  answerConfirm,
  confirmDialog,
  expectGeneration,
  fileTab,
  login,
  openEditor,
  openFile,
  openInspector,
  openSettingsFile,
  replaceEditorContent,
  saveNewSketch,
  saveState,
  settingControl,
  settingsDrawer,
  startFreshSketch,
  useFreshViewer,
  useSyncedSettings,
} from "./helpers";

const line = (page: Page) => page.locator("#editor .view-line").first();
const minimap = (page: Page) => page.locator("#editor .minimap");
const code = (page: Page) => page.locator("#editor .view-lines");
const slider = (page: Page) => page.locator('[data-param="fontSize"]');
const mark = (page: Page) =>
  page.locator('#view-settings [data-setting-key="fontSize"] .setting-origin');
const pick = (page: Page, name: string) =>
  page
    .locator("#view-settings .setting-scope")
    .getByRole("button", { name })
    .click();
const savedSettings = async (page: Page) =>
  (await page.request.get("/api/users/me/editor-settings")).json();

async function enter(page: Page): Promise<string> {
  const name = await useFreshViewer(page);
  useSyncedSettings(page);
  await openEditor(page);
  await login(page);
  return name;
}

test.describe("設定のパネルと editor.json", () => {
  test("このスケッチで変えると editor.json に書かれ、ファイルを直すとパネルに映り、ほかの作品には効かない", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await openEditor(page);
    await openInspector(page, "view");
    await slider(page).fill("20");
    await expect(line(page)).toHaveCSS("font-size", "20px");
    await expect(mark(page)).toBeHidden();
    await expect(fileTab(page, "editor.json")).toHaveCount(0);

    await pick(page, "このスケッチ");
    await slider(page).fill("28");
    await expect(line(page)).toHaveCSS("font-size", "28px");
    await expect(mark(page)).toHaveText("このスケッチ ×");
    await openFile(page, "editor.json");
    await expect(code(page)).toContainText('"fontSize": 28');

    await replaceEditorContent(page, '{ "fontSize": 32, "folding": true }');
    await expect(line(page)).toHaveCSS("font-size", "32px");
    await openInspector(page, "view");
    await expect(slider(page)).toHaveValue("32");

    // すべてのスケッチの側には、この作品の値が混ざらない。
    await pick(page, "すべてのスケッチ");
    await expect(slider(page)).toHaveValue("20");
    await mark(page).getByRole("button").click();
    await expect(line(page)).toHaveCSS("font-size", "20px");
    await expect(code(page)).not.toContainText("fontSize");
    await expect(code(page)).toContainText('"folding": true');

    await startFreshSketch(page);
    await expect(line(page)).toHaveCSS("font-size", "20px");
    await expect(fileTab(page, "editor.json")).toHaveCount(0);
  });

  test("パネルに無い Monaco の設定も書け、パネルの項目は別の名前で変えられない", async ({
    page,
  }) => {
    await openEditor(page);
    await expect(minimap(page)).toBeHidden();
    await addFile(page, "editor.json");
    await replaceEditorContent(
      page,
      '{ "editor.minimap.enabled": true, "editor.fontSize": 60 }'
    );
    await expect(minimap(page)).toBeVisible();
    await expect(line(page)).not.toHaveCSS("font-size", "60px");
    await expect(page.locator("#editor .squiggly-warning")).toHaveCount(1);
    // ほかの設定を変えても残り、書くのをやめると元に戻る。
    await openInspector(page, "view");
    await pick(page, "すべてのスケッチ");
    await slider(page).fill("20");
    await expect(line(page)).toHaveCSS("font-size", "20px");
    await expect(minimap(page)).toBeVisible();
    await replaceEditorContent(page, "{}");
    await expect(minimap(page)).toBeHidden();
  });

  test("書き間違えている間は最後の値で動き、パネルから変えると直す行へ行ける", async ({
    page,
  }) => {
    await openEditor(page);
    await openInspector(page, "view");
    await pick(page, "このスケッチ");
    await slider(page).fill("28");
    await openFile(page, "editor.json");
    await code(page).click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.insertText("oops");
    await expect(line(page)).toHaveCSS("font-size", "28px");
    await openFile(page, "sketch.js");
    await openInspector(page, "view");
    await slider(page).fill("20");
    await expect(slider(page)).toHaveValue("28");
    const toast = page.locator(".toast", { hasText: "4 行目" });
    await toast.getByRole("button", { name: "直す" }).click();
    await expect(fileTab(page, "editor.json")).toHaveAttribute(
      "aria-selected",
      "true"
    );
  });

  test("backstage の editor.json はすべてのスケッチの設定で、パネルで変えても版が増えない", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await enter(page);
    await openInspector(page, "view");
    await slider(page).fill("20");
    await openSettingsFile(page, "editor.json");
    await expectGeneration(page, 1);
    await expect(code(page)).toContainText('"fontSize": 20');
    const id = await saveNewSketch(page, "backstage", "unlisted");
    const head = async () =>
      (await page.request.get(`/api/sketches/${id}/head`)).json();

    // ファイルを直すと、アカウントの設定が変わる。
    await openFile(page, "editor.json");
    await replaceEditorContent(
      page,
      '{ "fontSize": 26, "folding": true, "editor.minimap.enabled": true }'
    );
    await expect
      .poll(() => savedSettings(page))
      .toMatchObject({
        settings: { fontSize: 26, folding: true, backstage: id },
      });
    await openInspector(page, "view");
    await expect(slider(page)).toHaveValue("26");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expectGeneration(page, 2);
    await expect(saveState(page)).toHaveAttribute("data-save-status", "saved");
    const saved = await head();
    await expect(page.locator(".setting-scope:visible")).toHaveCount(0);

    // ほかの作品で変えた分は、backstage を開くと入っている。版は増えない。
    await startFreshSketch(page);
    await expect(line(page)).toHaveCSS("font-size", "26px");
    // パネルに無い設定は、保存した版から届く。
    await expect(minimap(page)).toBeVisible();
    await openInspector(page, "view");
    await slider(page).fill("30");
    await openSettingsFile(page, "editor.json");
    await expect(page).toHaveURL(new RegExp(`sketch=${id}`));
    await expect(code(page)).toContainText('"fontSize": 30');
    await expect(confirmDialog(page)).toBeHidden();
    await expectGeneration(page, 1);
    expect(await head()).toEqual(saved);
  });

  test("人の backstage を派生しても、答えるまで自分の設定は替わらない", async ({
    page,
    browser,
  }) => {
    test.setTimeout(90_000);
    const context = await browser.newContext();
    const author = await context.newPage();
    const name = await enter(author);
    await openSettingsFile(author, "editor.json");
    await expectGeneration(author, 1);
    await replaceEditorContent(author, '{ "fontSize": 40 }');
    const theirs = await saveNewSketch(author, "backstage", "unlisted");
    await context.close();

    await enter(page);
    await openInspector(page, "view");
    await slider(page).fill("20");
    await page.goto(`/@${name}/${theirs}`);
    await page.locator("#sketch-fork-button").click();
    await page.locator("#fork-confirm").click();
    await page.waitForURL(/\/edit\?sketch=/);
    await expect(confirmDialog(page)).toContainText("20px → 40px");
    await expect(line(page)).toHaveCSS("font-size", "20px");
    await answerConfirm(page, "今のまま使う");
    await openFile(page, "editor.json");
    await expect(code(page)).toContainText('"fontSize": 20');
    await expect
      .poll(async () => JSON.stringify(await savedSettings(page)))
      .toContain('"backstage"');

    // 次に開いたときは、もう尋ねない。
    await page.reload();
    await expectGeneration(page, 1);
    await openFile(page, "editor.json");
    await expect(code(page)).toContainText('"fontSize": 20');
    await expect(confirmDialog(page)).toBeHidden();
  });

  test("設定のパネルは、決めた所を項目ごとに見せる", async ({ page }) => {
    await openEditor(page);
    await openInspector(page, "view");
    await pick(page, "このスケッチ");
    const folding = await (async () => {
      await page.locator("#more-settings").click();
      return settingControl(page, "folding");
    })();
    const origin = settingsDrawer(page).locator(
      '[data-setting-key="folding"] .setting-origin'
    );
    await expect(origin).toHaveText("既定");
    await folding.check();
    await expect(origin).toHaveText("このスケッチ ×");
    await settingsDrawer(page)
      .getByRole("button", { name: "このスケッチの設定を外す" })
      .click();
    await expect(origin).toHaveText("既定");
    await expect(folding).not.toBeChecked();
    await settingsDrawer(page)
      .locator(".setting-scope")
      .getByRole("button", { name: "すべてのスケッチ" })
      .click();
    await folding.check();
    await expect(origin).toHaveText("すべてのスケッチ");
  });
});
