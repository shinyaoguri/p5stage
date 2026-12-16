/**
 * 同じ作品を別のタブでも開いていることの知らせ (#737 / ADR 0113 の追記)。
 *
 * 数え方は Web Locks と BroadcastChannel に載っているので、同じコンテキストの複数のページで
 * 本物を通す。数え違えの細部 (bfcache・使えない環境) は単体テスト (`editing-tabs.test.ts`)。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  login,
  openEditor,
  saveButton,
  saveNewSketch,
  startFreshSketch,
} from "./helpers";
import { FAKE_VIEWER } from "./fake-github/viewer";

const banner = (page: Page) => page.locator("#other-tab-banner");

/** 「出ない」ことを見る前に、数え終わっているはずの長さを待つ。 */
const COUNTED_MS = 1_000;

async function openSketch(page: Page, id: string): Promise<void> {
  await page.goto(`/edit?sketch=${id}`);
  await expect(saveButton(page)).toHaveAttribute("data-save-status", "saved");
}

test.describe("同じ作品を別のタブでも開いている知らせ (#737)", () => {
  test("両方のタブに出て、片方を閉じると残ったタブから消える", async ({
    page,
    context,
  }) => {
    await openEditor(page);
    await login(page);
    // 保存で作品が決まったタブも、読み込み直さずに数えられる。
    const id = await saveNewSketch(page, "E2E 別のタブ", "unlisted");
    await page.waitForTimeout(COUNTED_MS);
    await expect(banner(page)).toBeHidden();

    const second = await context.newPage();
    await openSketch(second, id);
    await expect(banner(page)).toBeVisible();
    await expect(banner(second)).toBeVisible();
    await expect(
      page.getByRole("status").filter({ has: banner(page) })
    ).toHaveText(/別のタブでも開いています/);

    // 読み込み直しても数え直せる。
    await second.reload();
    await expect(banner(second)).toBeVisible();
    await expect(banner(page)).toBeVisible();

    await second.close();
    await expect(banner(page)).toBeHidden();

    // 別のページへ移っただけでも、編集しているタブではなくなる。
    const third = await context.newPage();
    await openSketch(third, id);
    await expect(banner(page)).toBeVisible();
    await third.goto("/");
    await expect(banner(page)).toBeHidden();
  });

  test("別の作品・作品ページ・保存前の新規では出ない", async ({
    page,
    context,
  }) => {
    await openEditor(page);
    await login(page);
    const first = await saveNewSketch(page, "E2E 別のタブ 1", "unlisted");
    await startFreshSketch(page);
    await saveNewSketch(page, "E2E 別のタブ 2", "unlisted");

    const other = await context.newPage();
    await openSketch(other, first);
    const viewing = await context.newPage();
    await viewing.goto(`/@${FAKE_VIEWER.login}/${first}`);
    await expect(viewing.locator(".sketch-page")).toBeVisible();
    const fresh = await context.newPage();
    await openEditor(fresh);

    await page.waitForTimeout(COUNTED_MS);
    await expect(banner(page)).toBeHidden();
    await expect(banner(other)).toBeHidden();
    await expect(banner(fresh)).toBeHidden();
  });

  test("落ちたタブは、別れの知らせが無くても数から外れる", async ({
    page,
    context,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "E2E 落ちたタブ", "unlisted");
    const doomed = await context.newPage();
    await openSketch(doomed, id);
    await expect(banner(page)).toBeVisible();

    const crashed = doomed.waitForEvent("crash");
    void doomed.goto("chrome://crash").catch(() => undefined);
    await crashed;
    await expect(banner(page)).toBeHidden();
  });
});
