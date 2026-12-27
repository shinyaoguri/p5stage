/**
 * スタジオの設定の自動保存と、保存の状態の表示 (#1463 / ADR 1461)。
 *
 * 送る順番とやり直しの間隔は単体テスト (`auto-saver.test.ts`) が見る。ここでは、実際の画面で
 * 理由と次の操作が出ることと、入力が消えないことを見る。
 */

import { expect, test, type Page, type Route } from "@playwright/test";

import { autoSaved, createStudioAsHost, openSettings } from "./studio-helpers";

const state = (page: Page) => page.locator("#studio-edit [data-save-state]");

/** このスタジオへの PATCH に `reply` で答える。戻り値を呼ぶとやめる。 */
async function intercept(
  page: Page,
  id: string,
  reply: (route: Route) => Promise<void>
): Promise<() => Promise<void>> {
  const url = `**/api/studios/${id}`;
  await page.route(url, reply);
  return () => page.unroute(url);
}

test.describe("スタジオの設定の自動保存 (#1463)", () => {
  test("変えて待つだけで残り、保存できたことが分かる", async ({ page }) => {
    const id = await createStudioAsHost(page, {
      title: `E2E 自動保存 ${Date.now()}`,
    });
    await openSettings(page, id);
    const edit = page.locator("#studio-edit");
    await expect(edit.getByRole("button", { name: "保存" })).toHaveCount(0);
    await expect(state(page)).toHaveText(/保存済み/);

    await edit.getByLabel("説明 (任意)").pressSequentially("押さずに残る");
    await expect(state(page).getByRole("status")).toHaveText("保存しました");
    await page.reload();
    await expect(edit.getByLabel("説明 (任意)")).toHaveValue("押さずに残る");

    // 空のタイトルは送らず、欄の下に理由を出す。
    const title = edit.getByLabel("タイトル");
    await title.fill("");
    await title.blur();
    await expect(edit.getByText("空にはできません")).toBeVisible();
    await expect(state(page)).toHaveAttribute("data-save-state", "dirty");
    await title.fill("直した題");
    await autoSaved(edit);
    await expect(edit.getByText("空にはできません")).toHaveCount(0);
    await expect(page.locator("#studio-back")).toHaveText("直した題");
  });

  test("保存できない間は理由と次の操作が出て、直ると自動で残る", async ({
    page,
    context,
  }) => {
    const id = await createStudioAsHost(page, {
      title: `E2E 保存の失敗 ${Date.now()}`,
    });
    await openSettings(page, id);
    const edit = page.locator("#studio-edit");
    const description = edit.getByLabel("説明 (任意)");

    // 通信が切れている。つながると、何もしなくても残る。
    await context.setOffline(true);
    await description.fill("オフラインで書いた");
    await expect(state(page)).toContainText("つながったら自動で保存します");
    await context.setOffline(false);
    await autoSaved(edit);

    // サーバーの不調。「今すぐやり直す」で待たずに送れる。
    let stop = await intercept(page, id, (route) =>
      route.fulfill({ status: 503, json: { error: "unavailable" } })
    );
    await description.fill("不調の間に書いた");
    await expect(state(page)).toContainText("自動でやり直しています");
    await stop();
    await state(page).getByRole("button", { name: "今すぐやり直す" }).click();
    await autoSaved(edit);

    // ログイン切れ。書きかけを残したまま、別のタブでログインし直せる。
    stop = await intercept(page, id, (route) =>
      route.fulfill({ status: 401, json: { error: "unauthorized" } })
    );
    await description.fill("ログインが切れても消えない");
    const login = state(page).getByRole("link", { name: "ログインし直す" });
    await expect(login).toHaveAttribute("target", "_blank");
    await expect(login).toHaveAttribute(
      "href",
      `/api/auth/login?next=${encodeURIComponent(`/studios/${id}/settings`)}`
    );
    await stop();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await autoSaved(edit);
    await page.reload();
    await expect(description).toHaveValue("ログインが切れても消えない");
  });

  test("保存できていないままページを離れようとすると、確かめる", async ({
    page,
  }) => {
    const id = await createStudioAsHost(page, {
      title: `E2E 離れる前 ${Date.now()}`,
    });
    await openSettings(page, id);
    const stop = await intercept(page, id, (route) => route.abort());
    await page.locator("#studio-edit").getByLabel("説明 (任意)").fill("途中");
    await expect(state(page)).toHaveAttribute("data-save-state", "failed");

    // 押す操作は、確かめに答えるまで終わらない。
    const asked = page.waitForEvent("dialog");
    const click = page.locator("#studio-back").click();
    const dialog = await asked;
    expect(dialog.type()).toBe("beforeunload");
    await dialog.dismiss();
    await click;
    await expect(page).toHaveURL(`/studios/${id}/settings`);
    await stop();
    await state(page).getByRole("button", { name: "今すぐやり直す" }).click();
    await autoSaved(page.locator("#studio-edit"));
  });
});
