/**
 * コレクションの進み具合と版の差分 (#275 / ADR 0057)。
 *
 * 確かめる約束:
 *
 * - 主催は、メンバーが出した作品の版を時系列で見る。出した版と、出した後の保存に印が付き、
 *   締切の線が引かれる
 * - 差分はサーバで組んだ HTML で出る。足した行・消した行が `+` / `-` の行として並ぶ
 * - メンバーには進み具合も差分も 404。コレクションに出されていない作品の差分も 404
 */

import { expect, test, type Page } from "@playwright/test";

import {
  openEditor,
  saveAgain,
  saveNewSketch,
  typeIntoEditor,
} from "./helpers";
import {
  addCollection,
  addOwn,
  collection,
  collectionMenu,
  createStudioAsHost,
  formsReady,
  gotoCollection,
  inviteUrl,
  joinAsMember,
  memberContext,
} from "./studio-helpers";

function sketchCode(marker: string): string {
  return `function setup(){ createCanvas(120,120); background(20); noLoop(); } // ${marker}`;
}

/** 応答の状態を返す (ページの中から引く。cookie はその文脈のもの)。 */
async function statusOf(page: Page, path: string): Promise<number> {
  return page.evaluate(async (path) => (await fetch(path)).status, path);
}

test.describe("進み具合と差分", () => {
  test("主催は版の時系列と差分を見て、メンバーには見えない", async ({
    page,
    browser,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E 進み具合 ${Date.now()}`,
    });
    await addCollection(page, {
      title: "課題",
      deadline: "2099-04-17T23:59",
    });
    const progressHref = await collection(page, "課題")
      .locator("[data-progress-link]")
      .getAttribute("href");
    const invite = await inviteUrl(page);
    expect(progressHref).toMatch(
      new RegExp(`^/studios/${id}/collections/[A-Za-z0-9_-]{16}/progress$`)
    );
    const progressPath = progressHref ?? "";

    const memberContextA = await memberContext(browser);
    try {
      // エディタと、スタジオのページを別のタブで持つ (出した後に同じ作品を保存し直す)。
      const editor = await memberContextA.newPage();
      await joinAsMember(editor, id, invite);
      await openEditor(editor);
      await typeIntoEditor(editor, sketchCode("FIRST_MARKER"));
      const title = "進み具合の作品";
      const sketchId = await saveNewSketch(editor, title, "unlisted");

      const studio = await memberContextA.newPage();
      await studio.goto(`/studios/${id}`);
      await addOwn(studio, "課題", { id: sketchId, title });

      await typeIntoEditor(editor, sketchCode("SECOND_MARKER"));
      await saveAgain(editor);

      // 主催の進み具合。
      await gotoCollection(page, "課題", id);
      await formsReady(page);
      await collectionMenu(collection(page, "課題"), "進み具合");
      await expect(page).toHaveURL(progressPath);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        "課題 の進み具合"
      );
      const row = page.locator(`[data-progress-sketch="${sketchId}"]`);
      await expect(row.getByRole("heading", { name: title })).toBeVisible();
      const revisions = row.locator("li[data-revision]");
      await expect(revisions).toHaveCount(2);
      await expect(revisions.nth(0)).toContainText("出した版");
      await expect(revisions.nth(0)).not.toContainText("出した後の保存");
      await expect(revisions.nth(1)).toContainText("出した後の保存");
      await expect(revisions.nth(1)).not.toContainText("締切後");
      // 締切は先なので、線はいちばん新しい版の後ろに引かれる。
      await expect(row.locator("ol > li").last()).toHaveAttribute(
        "data-deadline-line",
        ""
      );
      // 直前との差分は 2 つ目の版にだけある。
      await expect(
        revisions.nth(0).locator("[data-previous-diff]")
      ).toHaveCount(0);
      await expect(
        revisions.nth(1).locator("[data-previous-diff]")
      ).toHaveCount(1);

      // 出した版と最新の差分。
      await row.locator("[data-submitted-diff]").click();
      await expect(page).toHaveURL(/\/diff\?sketch=/);
      const file = page.locator('[data-diff-file="sketch.js"]');
      await expect(file.locator(".diff-line-removed")).toContainText(
        "FIRST_MARKER"
      );
      await expect(file.locator(".diff-line-added")).toContainText(
        "SECOND_MARKER"
      );
      await expect(file.locator(".diff-line-added .diff-marker")).toHaveText(
        "+"
      );
      const diffPath =
        new URL(page.url()).pathname + new URL(page.url()).search;

      // 出されていない作品の差分は、主催でも 404。
      const foreign = diffPath.replace(
        `sketch=${sketchId}`,
        "sketch=E2ENotInStudio01"
      );
      expect(await statusOf(page, foreign)).toBe(404);

      // メンバーには進み具合も差分も 404。
      expect(await statusOf(studio, progressPath)).toBe(404);
      expect(await statusOf(studio, diffPath)).toBe(404);
      // 応答はどちらも共有キャッシュに載せない。
      const response = await page.request.get(progressPath);
      expect(response.headers()["cache-control"]).toBe("private, no-store");
    } finally {
      await memberContextA.close();
    }
  });
});
