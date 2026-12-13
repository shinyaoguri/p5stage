/**
 * コード保存の応答を待つ間の改名 (#780)。
 *
 * 改名は手が止まってから 800 ミリ秒後に送る。その間にコード保存が着地しても、
 * 画面上の新しい名前を「送れた名前」として覚えてはいけない — 覚えると改名の PATCH が
 * 省かれ、読み直すと古い名前に戻る。完了の順を入れ替えて、名前とコードの両方が残ることを見る。
 */

import { expect, test, type Page, type Route } from "@playwright/test";

import {
  login,
  openEditor,
  openFile,
  readGistFiles,
  saveNewSketch,
  saveButton,
  setProjectName,
  typeIntoEditor,
} from "./helpers";

/** 作品の Gist の ID。 */
async function gistIdOf(page: Page, sketchId: string): Promise<string> {
  const response = await page.request.get(`/api/sketches/${sketchId}/files`);
  expect(response.status()).toBe(200);
  const body = (await response.json()) as { gist: { id: string } };
  return body.gist.id;
}

/** D1 にある作品名。 */
async function storedTitle(page: Page, sketchId: string): Promise<string> {
  const response = await page.request.get(`/api/sketches/${sketchId}`);
  expect(response.status()).toBe(200);
  const body = (await response.json()) as { sketch: { title: string } };
  return body.sketch.title;
}

/**
 * 次のコード保存 (PUT .../files) を 1 回だけ止める。`release` で送り出す。
 * 止めている間はサーバに届いていない (送り直しは止めない)。
 */
async function holdNextCodeSave(page: Page, sketchId: string) {
  let release: () => void = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let arrived: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  let used = false;
  await page.route(
    `**/api/sketches/${sketchId}/files`,
    async (route: Route) => {
      if (route.request().method() !== "PUT" || used) {
        await route.fallback();
        return;
      }
      used = true;
      arrived();
      await released;
      await route.fallback();
    }
  );
  return { held, release };
}

test.describe("コード保存の応答を待つ間の改名 (#780)", () => {
  test("改名の送信待ちの間にコード保存が着地しても、改名は送られる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 保存中の改名", "unlisted");
    const gistId = await gistIdOf(page, id);

    await openFile(page, "sketch.js");
    await typeIntoEditor(page, "// SAVED_WHILE_RENAMING");
    const hold = await holdNextCodeSave(page, id);
    await page.locator("#save").click();
    await hold.held;

    // 改名を予約し (800 ミリ秒待ち)、その待ちの間にコード保存を着地させる。
    await setProjectName(page, "E2E 保存中の改名 (改)");
    hold.release();
    await expect(saveButton(page)).toHaveAttribute("data-save-status", "saved");

    await expect
      .poll(() => storedTitle(page, id))
      .toBe("E2E 保存中の改名 (改)");
    const saved = await readGistFiles(page.request, gistId);
    expect(saved["sketch.js"]).toContain("SAVED_WHILE_RENAMING");
  });

  test("コード保存の応答より先に改名が終わっても、両方が残る", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 改名が先", "unlisted");
    const gistId = await gistIdOf(page, id);

    await openFile(page, "sketch.js");
    await typeIntoEditor(page, "// SAVED_AFTER_RENAME");
    const hold = await holdNextCodeSave(page, id);
    await page.locator("#save").click();
    await hold.held;

    // 改名 (D1 と Gist の見出し) を終えてから、止めていたコード保存を送り出す。
    const renamed = page.waitForResponse(
      (response) =>
        response.url().endsWith(`/api/sketches/${id}/gist-title`) &&
        response.ok()
    );
    await setProjectName(page, "E2E 改名が先 (改)");
    await renamed;
    hold.release();

    await expect(saveButton(page)).toHaveAttribute("data-save-status", "saved");
    await expect(page.locator("#save-conflict-banner")).toBeHidden();
    expect(await storedTitle(page, id)).toBe("E2E 改名が先 (改)");
    const saved = await readGistFiles(page.request, gistId);
    expect(saved["sketch.js"]).toContain("SAVED_AFTER_RENAME");
    expect(Object.keys(saved)).toContain("!E2E 改名が先 (改).md");
  });
});
