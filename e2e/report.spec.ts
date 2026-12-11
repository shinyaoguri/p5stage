/**
 * 作品の通報と、運営が一覧からだけ外す処分 (#451 / ADR 0085)。
 *
 * ログインする偽の利用者は管理者でもある (`ADMIN_GITHUB_IDS` — playwright.config.ts)。
 * 他人の作品 (e2e/seed.sql の `E2EForeignSkt001`) を通報し、同じ人が管理画面で外す・
 * 戻すまでを通す。外している間も作品ページは開ける。
 *
 * 通報がたまって仮に外れる閾値 (別々の 3 人) は単体テスト
 * (`apps/web/test/moderation-store.test.ts`) が見る。E2E の D1 は他の spec と共有なので、
 * 種を一覧から外したままにしない (外したらこのテストの中で戻す)。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  login,
  openEditor,
  openShareMenu,
  openSketchDrawer,
  saveNewSketch,
  sketchDrawer,
} from "./helpers";
import { WEB_ORIGIN } from "./origins";

const FOREIGN_ID = "E2EForeignSkt001";
const FOREIGN_PATH = `/@e2e-author/${FOREIGN_ID}`;

/** セッションを引き終えるまで待つ (`SketchActions` の `data-ready` 属性)。 */
async function settled(page: Page): Promise<void> {
  await expect(
    page.locator(".sketch-actions[data-ready='true']")
  ).toBeAttached();
}

test.describe("作品の通報", () => {
  test("他人の作品を通報し、管理画面で一覧から外して戻せる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await page.goto(FOREIGN_PATH);
    await settled(page);

    const drawer = await openSketchDrawer(page);
    await drawer.locator("#sketch-report-button").click();

    const dialog = page.locator("#report-dialog");
    await expect(dialog).toBeVisible();
    const confirm = dialog.locator("#report-confirm");
    // 理由を選ぶまでは送れない。
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel("スパム・宣伝").check();
    await dialog.locator("#report-note").fill("E2E の通報です");
    await confirm.click();
    await expect(dialog.locator("#report-done")).toBeVisible();
    await expect(confirm).toBeHidden();
    await dialog.getByRole("button", { name: "閉じる" }).click();
    await expect(dialog).toBeHidden();

    // 管理画面に、理由と添えた言葉が出る。
    await page.goto("/admin/reports");
    const item = page.locator(
      `#open-heading ~ ul .report-item[data-sketch-id='${FOREIGN_ID}']`
    );
    await expect(item).toContainText("スパム・宣伝 1");
    await expect(item).toContainText("E2E の通報です");
    await expect(item).toContainText("外していない");

    // 外す。通報は片付き、外している作品の一覧に移る。
    await item.getByRole("button", { name: "一覧から外す" }).click();
    await expect(page).toHaveURL((url) => url.pathname === "/admin/reports");
    await expect(item).toHaveCount(0);
    const hidden = page.locator(
      `#hidden-heading ~ ul .report-item[data-sketch-id='${FOREIGN_ID}']`
    );
    await expect(hidden).toBeVisible();

    try {
      // 外しても作品は消えない。URL からは開ける。
      const response = await page.request.get(`${WEB_ORIGIN}${FOREIGN_PATH}`);
      expect(response.status()).toBe(200);
    } finally {
      // 戻す (種を一覧から外したままにしない)。
      await page.goto("/admin/reports");
      await hidden.getByRole("button", { name: "一覧に戻す" }).click();
    }
    await expect(hidden).toHaveCount(0);
  });

  test("自分の作品には通報の導線が無く、API も断る。運営が外すと作品の情報で知らせる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 通報できない作品", "unlisted");

    await page.goto(`/s/${id}`);
    await settled(page);
    await openSketchDrawer(page);
    await expect(
      sketchDrawer(page).locator("#sketch-delete-button")
    ).toBeVisible();
    await expect(sketchDrawer(page).locator("#sketch-report")).toBeHidden();

    const response = await page.request.post(
      `${WEB_ORIGIN}/api/sketches/${id}/report`,
      {
        headers: { Origin: WEB_ORIGIN },
        data: { reason: "spam" },
      }
    );
    expect(response.status()).toBe(422);

    // 運営が外すと、作者には「共有」の公開範囲の下で知らせる (理由も数も出さない)。外すのは管理者の
    // API で直に (ログインしている人が管理者でもある)。
    const decide = (action: string) =>
      page.request.post(`${WEB_ORIGIN}/api/admin/reports/${id}`, {
        headers: { Origin: WEB_ORIGIN },
        form: { action },
        maxRedirects: 0,
      });
    expect((await decide("hide")).status()).toBe(303);
    try {
      await page.goto(`/edit?sketch=${id}`);
      await openShareMenu(page);
      await expect(page.locator("#share-visibility-note")).toHaveText(
        "運営の確認のため、一覧から外しています。心当たりが無いときは、利用規約の窓口からお知らせください"
      );
    } finally {
      expect((await decide("restore")).status()).toBe(303);
    }
  });

  test("ログインしていなければ通報の導線は出ず、管理画面は 404", async ({
    page,
  }) => {
    await page.goto(FOREIGN_PATH);
    await settled(page);
    await openSketchDrawer(page);
    await expect(sketchDrawer(page).locator("#sketch-report")).toBeHidden();

    const response = await page.request.get(`${WEB_ORIGIN}/admin/reports`);
    expect(response.status()).toBe(404);
    expect(response.headers()["cache-control"]).toBe("no-store");
  });
});
