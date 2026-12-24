/**
 * 確認の問い (`scripts/ui/confirm-dialog.ts`、#471・ADR 0064 追記) の回帰テスト。
 *
 * ネイティブの `confirm` / `alert` を置き換えた墨のダイアログが、答えどおりに進む / 止まること、
 * 危険な答えの型 (珊瑚・最初のフォーカスは「やめる」)、確かめた後の失敗を同じダイアログに
 * 出して開いたままにすること、開く動きがメニューの半分の長さであること、動きを減らす設定では
 * すぐ出てすぐ消えることを見る。個々の確認の文言と行き先は、それぞれの spec が見る。
 */

import { expect, test, type Page } from "@playwright/test";

import { BETA_ORIGIN, PRODUCTION_ORIGIN, serveAsBeta } from "./beta-origin";
import { FAKE_VIEWER } from "./fake-github/viewer";
import {
  addFile,
  answerConfirm,
  confirmDialog,
  fileTab,
  login,
  openInfoPanel,
  openEditor,
  saveNewSketch,
  typeIntoEditor,
} from "./helpers";

/** 中身のあるファイルを足し、その削除の問いを開く。 */
async function askToRemoveMemo(page: Page): Promise<void> {
  await fileTab(page, "memo.txt").locator(".file-tab-remove").click();
  await expect(confirmDialog(page)).toBeVisible();
}

test.describe("確認の問い", () => {
  test.beforeEach(async ({ page }) => {
    await openEditor(page);
    await addFile(page, "memo.txt");
    await typeIntoEditor(page, "e2e-memo");
  });

  test("「やめる」と Escape では止まり、主の答えで進む", async ({ page }) => {
    await askToRemoveMemo(page);
    await answerConfirm(page, "やめる");
    await expect(confirmDialog(page)).toHaveCount(0);
    await expect(fileTab(page, "memo.txt")).toBeVisible();

    await askToRemoveMemo(page);
    await page.keyboard.press("Escape");
    await expect(confirmDialog(page)).toHaveCount(0);
    await expect(fileTab(page, "memo.txt")).toBeVisible();
    // 閉じたダイアログは DOM に残らない (開くたびに組み直す)。
    await expect(page.locator("dialog.confirm-dialog")).toHaveCount(0);

    await askToRemoveMemo(page);
    await answerConfirm(page, "削除する");
    await expect(fileTab(page, "memo.txt")).toHaveCount(0);
  });

  test("取り消せない答えは珊瑚で塗らず、最初のフォーカスは「やめる」に置く", async ({
    page,
  }) => {
    await askToRemoveMemo(page);
    const dialog = confirmDialog(page);
    await expect(dialog.getByRole("heading")).toHaveText(
      "memo.txt を削除しますか"
    );
    await expect(dialog.getByRole("button", { name: "やめる" })).toBeFocused();

    const proceed = dialog.getByRole("button", { name: "削除する" });
    await expect(proceed).toHaveClass(/\bbutton-danger\b/);
    const look = await proceed.evaluate((element) => {
      const style = getComputedStyle(element);
      const danger = getComputedStyle(document.documentElement)
        .getPropertyValue("--danger")
        .trim();
      // `--danger` を色の値にして比べる (16 進のトークンと rgb() の計算値を揃える)。
      const probe = document.createElement("span");
      probe.style.color = danger;
      document.body.appendChild(probe);
      const dangerColor = getComputedStyle(probe).color;
      probe.remove();
      return {
        color: style.color,
        border: style.borderTopColor,
        background: style.backgroundColor,
        height: element.getBoundingClientRect().height,
        dangerColor,
      };
    });
    expect(look.color).toBe(look.dangerColor);
    expect(look.border).toBe(look.dangerColor);
    expect(look.background).toBe("rgba(0, 0, 0, 0)");
    // 答えのボタンは標準の高さ (`--control` 44px)。
    expect(look.height).toBeGreaterThanOrEqual(44);
  });

  test("開く動きはメニューの半分の長さ (中身が 3 項目で 520ms)", async ({
    page,
  }) => {
    await askToRemoveMemo(page);
    // 見出し・本文・答えの 3 項目。等倍なら 1040ms になる。
    const end = await confirmDialog(page).evaluate((dialog) => {
      const animations = dialog.getAnimations({ subtree: true });
      return Math.max(
        0,
        ...animations.map((animation) =>
          Number(animation.effect?.getComputedTiming().endTime ?? 0)
        )
      );
    });
    expect(end).toBe(520);
  });
});

test.describe("確認の問い (動きを減らす設定)", () => {
  test.use({ reducedMotion: "reduce" });

  test("動かさずにすぐ出し、答えればすぐ消える", async ({ page }) => {
    await openEditor(page);
    await addFile(page, "memo.txt");
    await typeIntoEditor(page, "e2e-memo");
    await askToRemoveMemo(page);
    expect(
      await confirmDialog(page).evaluate(
        (dialog) => dialog.getAnimations({ subtree: true }).length
      )
    ).toBe(0);
    await answerConfirm(page, "やめる");
    await expect(page.locator("dialog.confirm-dialog")).toHaveCount(0);
  });
});

test.describe("確かめた後の失敗", () => {
  test("作品を消せなかった理由は同じダイアログに出し、開いたままにする", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "消せない作品", "unlisted");
    await page.goto(`/@${FAKE_VIEWER.login}/${id}`);
    await expect(page.locator("#sketch-actions")).toHaveAttribute(
      "data-ready",
      "true"
    );

    // サーバが断った体にする (消える前に確かめたいのは、失敗の見せ方だけ)。
    await page.route(`**/api/sketches/${id}`, (route) =>
      route.request().method() === "DELETE"
        ? route.fulfill({
            status: 503,
            contentType: "application/json",
            body: JSON.stringify({ message: "e2e: いまは消せません" }),
          })
        : route.fallback()
    );
    // 削除は「情報」の区切りの下にある (#712)。
    await openInfoPanel(page);
    await page.locator("#sketch-delete-button").click();
    await answerConfirm(page, "削除する");

    const dialog = confirmDialog(page);
    await expect(dialog.locator(".app-dialog-error")).toHaveText(
      "e2e: いまは消せません"
    );
    await expect(dialog).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/${id}$`));
    // やり直すか、やめるかを選べる。
    await expect(
      dialog.getByRole("button", { name: "削除する" })
    ).toBeEnabled();
    await answerConfirm(page, "やめる");
    await expect(confirmDialog(page)).toHaveCount(0);
  });
});

test.describe("Beta の戻せない操作 (#1235)", () => {
  test("作品の削除を問わずに断り、本番の同じ画面を新しいタブで開く", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "Beta で消さない作品", "unlisted");
    const { writes } = await serveAsBeta(page);
    const path = `/@${FAKE_VIEWER.login}/${id}`;
    await page.goto(BETA_ORIGIN + path);
    await expect(page.locator("#sketch-actions")).toHaveAttribute(
      "data-ready",
      "true"
    );
    await openInfoPanel(page);
    await page.locator("#sketch-delete-button").click();

    await expect(confirmDialog(page).getByRole("heading")).toHaveText(
      "「削除する」は Beta ではできません"
    );
    const popup = page.waitForEvent("popup");
    await answerConfirm(page, "本番で開く");
    const opened = new URL((await popup).url());
    expect(opened.origin + opened.pathname).toBe(PRODUCTION_ORIGIN + path);
    await expect(confirmDialog(page)).toHaveCount(0);
    expect(writes.filter((write) => write.startsWith("DELETE"))).toEqual([]);
  });
});
