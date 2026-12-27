/**
 * 同じ作品を 2 つのタブで開いたときの保存 (#664)。
 *
 * 保存は「今 Gist にあって送られてこなかった名前を消す」差分を作る。古い版の上で書いた
 * タブがそのまま送ると、別のタブで足したファイルが消える。保存は編集元の版を添え、
 * 食い違えば書かずに断る。断られたタブは手元の編集を残したまま最新の版と合わせ、
 * 保存し直せる。正本は偽 GitHub を直接読んで確かめる (`readGistFiles`)。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  addFile,
  fileTab,
  login,
  openEditor,
  openFile,
  readGistFiles,
  saveAgain,
  saveButton,
  saveNewSketch,
  setProjectName,
  typeIntoEditor,
} from "./helpers";

/** 作品の Gist の ID。保存済みの作品だけ。 */
async function gistIdOf(page: Page, sketchId: string): Promise<string> {
  const response = await page.request.get(`/api/sketches/${sketchId}/files`);
  expect(response.status()).toBe(200);
  const body = (await response.json()) as { gist: { id: string } };
  return body.gist.id;
}

/** 同じログインのまま、同じ作品をもう 1 つのタブで開く。 */
async function openInAnotherTab(page: Page, sketchId: string): Promise<Page> {
  const other = await page.context().newPage();
  await other.goto(`/edit?sketch=${sketchId}`);
  await expect(saveButton(other)).toHaveAttribute("data-save-status", "saved");
  return other;
}

test.describe("2 つのタブからの保存 (#664)", () => {
  test("古いタブから保存しても、別のタブで足したファイルは消えず、合わせてから保存し直せる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 保存の競合", "unlisted");
    const gistId = await gistIdOf(page, id);

    // 別のタブでファイルを足して保存する。
    const other = await openInAnotherTab(page, id);
    await addFile(other, "added.js");
    await typeIntoEditor(other, "// ADDED_IN_OTHER_TAB");
    await saveAgain(other);

    // 古いタブ (追加を知らない) で別のファイルを書いて保存する。
    await openFile(page, "sketch.js");
    await typeIntoEditor(page, "// EDITED_IN_STALE_TAB");
    await page.locator("#save").click();

    // 書かずに断られる。正本には足したファイルが残っている。
    const banner = page.locator("#save-conflict-banner");
    await expect(banner).toBeVisible();
    await expect(saveButton(page)).toHaveAttribute("data-save-status", "error");
    await expect(page.locator("#save-revision")).toContainText("保存失敗");
    // 競合を解消するまで、設定を閉じても打鍵中でも失敗が読める。
    await page.locator("#editor .view-lines").click();
    await page.keyboard.press("ArrowRight");
    await expect(page.locator("html")).toHaveAttribute(
      "data-bar-quiet",
      "true"
    );
    await expect(page.locator(".chrome")).toHaveCSS("opacity", "0.19");
    await expect(page.locator(".inspector-head")).toHaveCSS("opacity", "1");
    await expect(page.locator(".save-destination")).toBeInViewport();
    await expect(page.locator("#inspect-close")).toBeInViewport();
    await page.locator("#inspect-close").click();
    await page.locator("#editor .view-lines").click();
    await page.keyboard.press("ArrowLeft");
    await expect(page.locator(".chrome")).toHaveCSS("opacity", "0.19");
    await expect(page.locator("#editor-tools")).toHaveCSS("opacity", "1");
    await expect(page.locator("#inspect-status")).toContainText("保存失敗");
    await page.locator("#inspect-open").click();
    const kept = await readGistFiles(page.request, gistId);
    expect(kept["added.js"]).toContain("ADDED_IN_OTHER_TAB");
    expect(kept["sketch.js"]).not.toContain("EDITED_IN_STALE_TAB");

    // 合わせると、足されたファイルが手元に来て、手元の編集も残る。
    await page.locator("#save-conflict-merge").click();
    await expect(banner).toBeHidden();
    await expect(fileTab(page, "added.js")).toBeVisible();
    await expect(page.locator("#editor")).toContainText("EDITED_IN_STALE_TAB");

    await saveAgain(page);
    const saved = await readGistFiles(page.request, gistId);
    expect(saved["added.js"]).toContain("ADDED_IN_OTHER_TAB");
    expect(saved["sketch.js"]).toContain("EDITED_IN_STALE_TAB");
    await other.close();
  });

  test("別のタブで名前を変えただけなら、帯を出さずにそのまま保存できる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 改名だけの競合", "unlisted");
    const gistId = await gistIdOf(page, id);

    // 名前の書き戻しも Gist の版を進める (タイトルファイル)。利用者のファイルは変わらない。
    const other = await openInAnotherTab(page, id);
    const renamed = other.waitForResponse(
      (response) =>
        response.url().endsWith(`/api/sketches/${id}/gist-title`) &&
        response.ok()
    );
    await setProjectName(other, "E2E 改名だけの競合 (改)");
    await renamed;

    await openFile(page, "sketch.js");
    await typeIntoEditor(page, "// AFTER_RENAME_ELSEWHERE");
    await page.locator("#save").click();

    await expect(saveButton(page)).toHaveAttribute("data-save-status", "saved");
    await expect(page.locator("#save-conflict-banner")).toBeHidden();
    const saved = await readGistFiles(page.request, gistId);
    expect(saved["sketch.js"]).toContain("AFTER_RENAME_ELSEWHERE");
    await other.close();
  });

  /*
   * このタブの改名 (と AI の関与の申告) は Gist の見出しを書き、版を進める (#777)。
   * 進んだ版を編集元に採ると、その間に別のタブが足したファイルを知らないまま照合を
   * 通り、保存の差分がそのファイルを消す。見出しの更新では編集元を進めず、次の保存は
   * 競合として扱う (中身が編集元と同じときだけ帯を出さずに送り直す)。下の 2 本は対。
   */
  test("別のタブでファイルを足した後にこのタブで改名して保存しても、足したファイルは消えない (#777)", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 改名後の競合", "unlisted");
    const gistId = await gistIdOf(page, id);

    const other = await openInAnotherTab(page, id);
    await addFile(other, "added.js");
    await typeIntoEditor(other, "// ADDED_BEFORE_RENAME");
    await saveAgain(other);

    // 古いタブ (追加を知らない) で改名し、見出しの書き換えまで待つ。
    const renamed = page.waitForResponse(
      (response) =>
        response.url().endsWith(`/api/sketches/${id}/gist-title`) &&
        response.ok()
    );
    await setProjectName(page, "E2E 改名後の競合 (改)");
    await renamed;

    await openFile(page, "sketch.js");
    await typeIntoEditor(page, "// EDITED_AFTER_RENAME");
    await page.locator("#save").click();

    await expect(page.locator("#save-conflict-banner")).toBeVisible();
    const kept = await readGistFiles(page.request, gistId);
    expect(kept["added.js"]).toContain("ADDED_BEFORE_RENAME");
    expect(kept["sketch.js"]).not.toContain("EDITED_AFTER_RENAME");

    await page.locator("#save-conflict-merge").click();
    await expect(fileTab(page, "added.js")).toBeVisible();
    await saveAgain(page);
    const saved = await readGistFiles(page.request, gistId);
    expect(saved["added.js"]).toContain("ADDED_BEFORE_RENAME");
    expect(saved["sketch.js"]).toContain("EDITED_AFTER_RENAME");
    await other.close();
  });

  test("このタブで改名しただけなら、帯を出さずにそのまま保存できる (#777)", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 改名だけ", "unlisted");
    const gistId = await gistIdOf(page, id);

    const renamed = page.waitForResponse(
      (response) =>
        response.url().endsWith(`/api/sketches/${id}/gist-title`) &&
        response.ok()
    );
    await setProjectName(page, "E2E 改名だけ (改)");
    await renamed;

    await openFile(page, "sketch.js");
    await typeIntoEditor(page, "// EDITED_AFTER_OWN_RENAME");
    await page.locator("#save").click();

    await expect(saveButton(page)).toHaveAttribute("data-save-status", "saved");
    await expect(page.locator("#save-conflict-banner")).toBeHidden();
    const saved = await readGistFiles(page.request, gistId);
    expect(saved["sketch.js"]).toContain("EDITED_AFTER_OWN_RENAME");
    expect(Object.keys(saved)).toContain("!E2E 改名だけ (改).md");
  });
});
