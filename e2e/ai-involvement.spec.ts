/**
 * 作品への AI の関与の申告 (#458 / ADR 0071)。
 *
 * エディタの「作品の情報」で選ぶと、D1 に入り、保存を待たずに Gist のタイトルファイルにも
 * 1 行で写り、作品ページの札に出る。タイトルファイルは Gist にしか現れないので、
 * 偽 GitHub を直接読んで確かめる (`gist-title-file.spec.ts` と同じ形)。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  login,
  openEditor,
  openEditDrawer,
  readGistFiles,
  saveNewSketch,
} from "./helpers";

/** 作品の Gist のタイトルファイルの中身。 */
async function titleFile(
  page: Page,
  sketchId: string,
  title: string
): Promise<string | undefined> {
  const response = await page.request.get(`/api/sketches/${sketchId}`);
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as {
    sketch: { gistId: string | null };
  };
  const files = await readGistFiles(page.request, body.sketch.gistId ?? "");
  return files[`!${title}.md`];
}

test.describe("AI の関与の申告", () => {
  test("作品の情報で選ぶと、Gist の見出しと作品ページに出て、未申告へ戻せる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 申告", "unlisted");

    // 選ぶ前は未申告。タイトルファイルにも行は無い。
    expect(await titleFile(page, id, "E2E 申告")).not.toContain("AI の関与");
    await page.goto(`/s/${id}`);
    // 作品ページでは帯の「情報」の中に並ぶ (#712)。
    await expect(page.locator("#sketch-ai-involvement")).toHaveText("未申告");

    await page.goto(`/edit?sketch=${id}`);
    await openEditDrawer(page);
    const select = page.locator("#ai-involvement-select");
    await expect(select).toHaveValue("");
    await select.selectOption("collaborative");
    await expect(page.locator("#ai-involvement-hint")).toContainText(
      "AI がコードの相当部分を書き"
    );
    await page.locator("#sketch-info-confirm").click();
    await expect(page.locator("#sketch-info-confirm")).toHaveText(
      "保存しました"
    );

    // 保存を待たずに見出しが書き直される。
    await expect
      .poll(() => titleFile(page, id, "E2E 申告"))
      .toContain("AI の関与: 共作 (作者の申告)");

    await page.goto(`/s/${id}`);
    const badge = page.locator("#sketch-ai-involvement");
    await expect(badge).toHaveText("共作");
    await expect(badge).toHaveAttribute("title", /作者の申告/);

    // 開き直すと選んだ値が入っていて、未申告へ戻せる。
    await page.goto(`/edit?sketch=${id}`);
    await openEditDrawer(page);
    await expect(select).toHaveValue("collaborative");
    await select.selectOption("");
    await page.locator("#sketch-info-confirm").click();
    await expect(page.locator("#sketch-info-confirm")).toHaveText(
      "保存しました"
    );
    await expect
      .poll(() => titleFile(page, id, "E2E 申告"))
      .not.toContain("AI の関与");
  });
});
