/**
 * 実行のたびの自動保存が送る中身 (#665)。
 *
 * 自動保存は実行から間引いて送る。送るのは**実行した中身**で、間引きの待ちの間に打った
 * 分は送らない — 履歴は「動かした形」の並びで (ADR 0010)、ライブの観覧者も作者の画面で
 * 動いている中身を受け取る。打った分は下書きに残り、次の実行か明示の保存で送る。
 * 正本は偽 GitHub を直接読んで確かめる (`readGistFiles`)。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  login,
  openEditor,
  readDraftFile,
  readGistFiles,
  replaceEditorContent,
  saveButton,
  saveNewSketch,
} from "./helpers";

async function gistIdOf(page: Page, sketchId: string): Promise<string> {
  const response = await page.request.get(`/api/sketches/${sketchId}/files`);
  expect(response.status()).toBe(200);
  const body = (await response.json()) as { gist: { id: string } };
  return body.gist.id;
}

test("実行の後に打った分は自動保存に載らず、下書きに残る (#665)", async ({
  page,
}) => {
  await openEditor(page);
  await login(page);
  const id = await saveNewSketch(
    page,
    "E2E 実行した中身の自動保存",
    "unlisted"
  );
  const gistId = await gistIdOf(page, id);

  const autosaved = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().endsWith(`/api/sketches/${id}/files`)
  );
  await replaceEditorContent(page, "// RAN_BEFORE_AUTOSAVE\n");
  // ボタンは動いている間「止める」になるので、ショートカットで実行する。
  await page.keyboard.press("ControlOrMeta+Enter");
  // 間引きの待ち (1.5 秒) の間に打つ。まだ実行していない。
  await replaceEditorContent(page, "// TYPED_AFTER_RUN\n");
  expect((await autosaved).status()).toBe(200);

  const saved = await readGistFiles(page.request, gistId);
  expect(saved["sketch.js"]).toContain("RAN_BEFORE_AUTOSAVE");
  expect(saved["sketch.js"]).not.toContain("TYPED_AFTER_RUN");
  // 打った分は捨てない。下書きに残り、次の実行か保存で送る。
  await expect.poll(() => readDraftFile(page)).toContain("TYPED_AFTER_RUN");
});

test("構文エラーのある実行は自動保存せず、直して実行したら保存する (#959)", async ({
  page,
}) => {
  await openEditor(page);
  await login(page);
  const id = await saveNewSketch(page, "E2E 構文エラーの実行", "unlisted");
  const gistId = await gistIdOf(page, id);

  const puts: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "PUT" &&
      request.url().endsWith(`/api/sketches/${id}/files`)
    ) {
      puts.push(request.url());
    }
  });

  await replaceEditorContent(page, "// BROKEN_RUN\nfunction draw( {\n");
  await page.keyboard.press("ControlOrMeta+Enter");
  // 外したことは保存のボタンが言う。答えは言語サービスから非同期に来る。
  await expect(saveButton(page)).toHaveAttribute(
    "data-skipped-run",
    "syntax-error"
  );
  // 間引きの待ち (1.5 秒) を過ぎても送らない。
  await page.waitForTimeout(2500);
  expect(puts).toEqual([]);
  expect(
    (await readGistFiles(page.request, gistId))["sketch.js"]
  ).not.toContain("BROKEN_RUN");
  // 送っていない中身は下書きに残る。
  await expect.poll(() => readDraftFile(page)).toContain("BROKEN_RUN");

  const autosaved = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().endsWith(`/api/sketches/${id}/files`)
  );
  await replaceEditorContent(page, "// FIXED_RUN\nfunction draw() {}\n");
  await page.keyboard.press("ControlOrMeta+Enter");
  expect((await autosaved).status()).toBe(200);
  await expect(saveButton(page)).not.toHaveAttribute("data-skipped-run");
  expect((await readGistFiles(page.request, gistId))["sketch.js"]).toContain(
    "FIXED_RUN"
  );
});
