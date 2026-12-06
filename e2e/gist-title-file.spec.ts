/**
 * Gist のタイトルファイル (#303 / ADR 0046)。
 *
 * gist.github.com の一覧とページは ASCII 順で先頭のファイル名を見出しにするので、
 * p5stage は保存のたびに `!<作品名>.md` を書く。タイトルファイルは Gist にしか
 * 現れない (エディタのファイル一覧には出ない) ので、偽 GitHub を直接読んで確かめる。
 * 改名の後始末 (古いタイトルファイルを消す) は、PATCH が送らなかったファイルを残す
 * 偽 GitHub の意味論と合わせて初めて確かめられる。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  fileTab,
  fileTabNames,
  login,
  openEditor,
  readGistFiles,
  saveAgain,
  saveNewSketch,
  setProjectName,
  typeIntoEditor,
} from "./helpers";

/** 作品の Gist のファイル名 (ASCII 順)。 */
async function gistFileNames(page: Page, sketchId: string): Promise<string[]> {
  const response = await page.request.get(`/api/sketches/${sketchId}`);
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as {
    sketch: { gistId: string | null };
  };
  expect(body.sketch.gistId).not.toBeNull();
  const files = await readGistFiles(page.request, body.sketch.gistId ?? "");
  return Object.keys(files).sort();
}

/** 作品名が D1 へ書き戻されるまで待つ (入力欄は手が止まってから書き戻す)。 */
async function waitForTitle(
  page: Page,
  sketchId: string,
  title: string
): Promise<void> {
  await expect
    .poll(async () => {
      const response = await page.request.get(`/api/sketches/${sketchId}`);
      if (!response.ok()) return null;
      const body = (await response.json()) as { sketch?: { title?: string } };
      return body.sketch?.title ?? null;
    })
    .toBe(title);
}

test.describe("Gist のタイトルファイル", () => {
  test("保存すると作品名のファイルが Gist の先頭に並び、エディタには出ない", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 見出し", "unlisted");

    const names = await gistFileNames(page, id);
    // LICENSE (既定の CC BY-SA) より前に並ぶ。
    expect(names[0]).toBe("!E2E 見出し.md");
    expect(names).toContain("LICENSE");

    // 開き直しても、タイトルファイルはタブに並ばない (読み出しで外れる)。
    await page.goto(`/edit?sketch=${id}`);
    await expect(fileTab(page, "sketch.js")).toBeVisible();
    expect(await fileTabNames(page).allTextContents()).not.toContain(
      "!E2E 見出し.md"
    );
  });

  test("改名して保存すると、古いタイトルファイルが消えて新しい名前に替わる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 旧い名前", "unlisted");
    expect(await gistFileNames(page, id)).toContain("!E2E 旧い名前.md");

    await setProjectName(page, "E2E 新しい名前");
    await waitForTitle(page, id, "E2E 新しい名前");
    await typeIntoEditor(page, "function setup() { createCanvas(10, 10); }");
    await saveAgain(page);

    const names = await gistFileNames(page, id);
    expect(names).toContain("!E2E 新しい名前.md");
    expect(names).not.toContain("!E2E 旧い名前.md");
  });
});
