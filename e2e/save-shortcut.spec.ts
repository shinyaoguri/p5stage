/**
 * ⌘/Ctrl + S での保存 (#1296)。「保存」を押したときと同じ結果になることと、どこに
 * フォーカスがあっても効くことを見る。作品にフォーカスがある間はランナーが中継するので、
 * 2 段の iframe を跨ぐ経路は単体テストでは確かめられない。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  editorModifier,
  login,
  openEditor,
  openInspector,
  previewFrame,
  projectName,
  saveButton,
  setProjectName,
  typeIntoEditor,
} from "./helpers";

const SAVE = "ControlOrMeta+s";

/** 版を作る要求 (作成と更新) を数える。 */
function countSaves(page: Page): () => number {
  let count = 0;
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (!pathname.startsWith("/api/sketches")) return;
    if (request.postData()?.includes("sketch.js") === true) count += 1;
  });
  return () => count;
}

const expectSaved = (page: Page) =>
  expect(saveButton(page)).toHaveAttribute("data-save-status", "saved");

test("コード・入力欄・作品のどこからでも保存でき、変更が無ければ送らない", async ({
  page,
}) => {
  const saves = countSaves(page);
  // ブラウザの「ページを保存」へ流れていないかを、既定の動作が止まったかで見る。
  await page.addInitScript(() => {
    const seen: boolean[] = [];
    Object.assign(window, { e2eSaveKeys: seen });
    window.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "s" || !(event.ctrlKey || event.metaKey)) return;
        setTimeout(() => seen.push(event.defaultPrevented), 0);
      },
      { capture: true }
    );
  });
  await openEditor(page);
  await login(page);

  // 初めての保存。コードの欄から。
  await setProjectName(page, "e2e-save-shortcut");
  await typeIntoEditor(page, "// one");
  await page.keyboard.press(SAVE);
  await expectSaved(page);
  expect(new URL(page.url()).searchParams.get("sketch")).not.toBeNull();
  expect(saves()).toBe(1);

  // 変更が無ければ送らない。
  await page.keyboard.press(SAVE);
  await page.keyboard.press(SAVE);

  // パネルの入力欄から。押しっぱなし (自動の繰り返し) でも 1 回だけ。
  await typeIntoEditor(page, "// two");
  await openInspector(page);
  await projectName(page).focus();
  const modifier = await editorModifier(page);
  await page.keyboard.down(modifier);
  for (let i = 0; i < 4; i += 1) await page.keyboard.down("s");
  await page.keyboard.up("s");
  await page.keyboard.up(modifier);
  await expectSaved(page);
  expect(saves()).toBe(2);

  // 作品を操作しているとき。フォーカスは別オリジンの iframe の中にある。
  await typeIntoEditor(page, "// three");
  await expect(saveButton(page)).toHaveAttribute("data-save-status", "dirty");
  await openInspector(page, "view");
  await page.locator("#view-art").click();
  await expect(previewFrame(page)).toBeFocused();
  await expect(async () => {
    await page.keyboard.press(SAVE);
    await expect(saveButton(page)).toHaveAttribute(
      "data-save-status",
      "saved",
      { timeout: 1_000 }
    );
  }).toPass();
  expect(saves()).toBe(3);

  const keys = await page.evaluate(
    () => (window as unknown as { e2eSaveKeys: boolean[] }).e2eSaveKeys
  );
  expect(keys.length).toBeGreaterThan(3);
  expect(keys.every(Boolean)).toBe(true);
});

test("ログインしていなければ、「保存」と同じ案内を出す", async ({ page }) => {
  await openEditor(page);
  await typeIntoEditor(page, "// signed out");
  await page.keyboard.press(SAVE);
  const dialog = page.locator("dialog:modal");
  await expect(dialog).toBeVisible();
  const byKey = await dialog.innerText();
  // 開いている間にもう一度押しても重ねない。
  await page.keyboard.press(SAVE);
  await expect(dialog).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  await openInspector(page);
  await saveButton(page).click();
  await expect(dialog).toBeVisible();
  expect(await dialog.innerText()).toBe(byKey);
});
