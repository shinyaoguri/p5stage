/**
 * 読めなかった作品を開いたとき (#546)。
 *
 * ログインしていない・他人の作品・無い作品の id は、**自分の保存済みの作品として採らない**。
 * 採ると、中身は既定のテンプレートなのに作者向けの操作 (公開範囲・削除) が出て、
 * 保存は他人の id へ送られて断られる。新しいスケッチとして始め、読めなかった理由は
 * 警告アイコンに出す (toolbar.spec.ts の「直すまで続く条件」)。
 *
 * 一時的に読めなかっただけ (通信・サーバの失敗) のときに採ることは、単体テスト
 * (open-sketch.test.ts) が見る。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  login,
  openEditor,
  openShareMenu,
  openSketchInfo,
  saveButton,
  typeIntoEditor,
  warningIndicator,
} from "./helpers";

/** 種の作品 (e2e-author のもの)。テストでログインする人の作品ではない。 */
const FOREIGN_SKETCH = "E2EForeignSkt001";

/** 作者向けの操作が出ていないこと (新しいスケッチと同じ姿)。 */
async function expectNewSketch(page: Page): Promise<void> {
  await openSketchInfo(page);
  const drawer = page.locator("#sketch-info");
  // 削除はドロワーの末尾にあり、保存前は出ない (ADR 0099 決定 6)。
  await expect(drawer.locator("#sketch-delete-button")).toBeHidden();
  await expect(drawer.locator("#sketch-info-note")).toHaveText(
    /まだ保存されていません/
  );
  // 保存前でも、作品のライセンス (どれも CC BY 4.0) を言う。
  await expect(drawer.locator("dd[data-fact='license'] a")).toHaveText(
    "CC BY 4.0"
  );
  await expect(drawer.locator("#sketch-delete-button")).toBeHidden();
  await page.keyboard.press("Escape");
  // 公開範囲の切り替えは「共有」にあり、保存前は出ない (ADR 0110 決定 2)。
  await openShareMenu(page);
  await expect(page.locator("#share-unsaved")).toBeVisible();
  await expect(page.locator("#share-visibility-public")).toBeHidden();
  await page.keyboard.press("Escape");
}

test.describe("読めなかった作品を開く (#546)", () => {
  test("ログインしていなければ、新しいスケッチとして開き、理由を言う", async ({
    page,
  }) => {
    await openEditor(page);
    await page.goto(`/edit?sketch=${FOREIGN_SKETCH}`);

    await expect(warningIndicator(page)).toHaveAttribute(
      "aria-label",
      /ログインが必要です \(新しいスケッチとして開いています\)/
    );
    // ログインした後に開き直せるよう、URL はそのまま。
    expect(new URL(page.url()).searchParams.get("sketch")).toBe(FOREIGN_SKETCH);
    await expectNewSketch(page);
  });

  test("他人の作品なら新しいスケッチとして開き、保存は新しい作品になる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    const sent: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() !== "GET" && path.startsWith("/api/sketches/")) {
        sent.push(`${request.method()} ${path}`);
      }
    });

    await page.goto(`/edit?sketch=${FOREIGN_SKETCH}`);
    await expect(warningIndicator(page)).toHaveAttribute(
      "aria-label",
      /作品が見つかりません \(新しいスケッチとして開いています\)/
    );
    await expectNewSketch(page);

    await typeIntoEditor(page, 'console.log("e2e-unreadable");');
    await page.locator("#save").click();
    await expect(saveButton(page)).toHaveAttribute("data-save-status", "saved");

    // 他人の id へは何も送っていない。できたのは自分の新しい作品。
    expect(sent.filter((line) => line.includes(FOREIGN_SKETCH))).toEqual([]);
    const id = new URL(page.url()).searchParams.get("sketch");
    expect(id).not.toBeNull();
    expect(id).not.toBe(FOREIGN_SKETCH);
  });
});
