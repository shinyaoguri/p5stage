/**
 * GitHub の認証が切れて保存できないとき (#1264)。
 *
 * p5stage のセッションは生きていて画面はログイン中のままなので、理由と直し方を画面に出す。
 * 認証が切れた応答は `page.route` で作る (偽 GitHub のトークンは切れない)。
 *
 * - 保存を押して断られたら問いを出し、ログアウトを挟まずにログインし直せる。同じ作品へ戻り、
 *   書きかけが残っていて、そのまま保存できる
 * - 自動保存が断られたときは、書いている手を止めない知らせにする
 */

import { expect, test, type Page } from "@playwright/test";

import {
  answerConfirm,
  completeLogin,
  confirmDialog,
  login,
  openEditor,
  readGistFiles,
  replaceEditorContent,
  saveAgain,
  saveState,
  saveNewSketch,
  toasts,
} from "./helpers";

const FILES_API = /\/api\/sketches\/[^/]+\/(files|runs)$/;

/** 保存の要求だけを、GitHub の認証が切れた応答で断る。 */
async function expireGitHubLogin(page: Page): Promise<void> {
  await page.route(FILES_API, async (route) => {
    if (route.request().method() === "GET") return route.fallback();
    await route.fulfill({
      status: 401,
      json: {
        error: "github_auth",
        message: "GitHub の認証が切れました。ログインし直してください",
      },
    });
  });
}

test("初回の保存で切れていたら、ログインし直して同じ作品を保存できる", async ({
  page,
}) => {
  await openEditor(page);
  await login(page);
  await replaceEditorContent(page, "// BEFORE_RELOGIN\n");
  await expireGitHubLogin(page);

  await page.locator("#save").click();
  await expect(confirmDialog(page)).toContainText("GitHub の認証が切れました");
  await expect(saveState(page)).toHaveAttribute("data-save-status", "error");
  const id = new URL(page.url()).searchParams.get("sketch");
  expect(id).not.toBeNull();

  await page.unroute(FILES_API);
  await completeLogin(page, () => answerConfirm(page, "GitHub へ進む"));

  await expect(page).toHaveURL(new RegExp(`[?&]sketch=${id}`));
  await expect(page.locator(".monaco-editor").first()).toContainText(
    "BEFORE_RELOGIN"
  );
  await saveAgain(page);
  const response = await page.request.get(`/api/sketches/${id}/files`);
  const { gist } = (await response.json()) as { gist: { id: string } };
  const saved = await readGistFiles(page.request, gist.id);
  expect(saved["sketch.js"]).toContain("BEFORE_RELOGIN");
});

test("自動保存で切れていたら、問いで止めずに知らせる", async ({ page }) => {
  await openEditor(page);
  await login(page);
  await saveNewSketch(page, "E2E 認証切れの自動保存", "unlisted");
  await expireGitHubLogin(page);

  await replaceEditorContent(page, "// AUTOSAVE\n");
  await page.keyboard.press("ControlOrMeta+Enter");

  const notice = toasts(page, "error");
  await expect(notice).toContainText("GitHub の認証が切れました");
  await expect(
    notice.getByRole("button", { name: "ログインし直す" })
  ).toBeVisible();
  await expect(confirmDialog(page)).toHaveCount(0);
});
