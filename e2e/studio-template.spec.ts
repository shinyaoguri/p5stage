/**
 * コレクションの雛形と、雛形からの派生の系譜 (#276 / ADR 0060)。
 *
 * 確かめる約束:
 *
 * - 主催がコレクションに雛形を指定すると、所属者に「この雛形から始める」が出る。押すと
 *   作品ページの「派生させる」と同じ確認を経て、派生がエディタで開く
 * - 主催の系譜の画面に、メンバーの派生が「出した」の印付きで並ぶ
 * - メンバーには系譜が 404。雛形にできない作品は API が 400 で断る
 */

import { expect, test, type Page } from "@playwright/test";

import { openEditor, saveNewSketch, typeIntoEditor } from "./helpers";
import {
  addCollection,
  callApi,
  collection,
  collectionMenu,
  createStudioAsHost,
  formsReady,
  gotoCollection,
  inviteUrl,
  joinAsMember,
  memberContext,
} from "./studio-helpers";

/** 応答の状態を返す (ページの中から引く。cookie はその文脈のもの)。 */
async function statusOf(page: Page, path: string): Promise<number> {
  return page.evaluate(async (path) => (await fetch(path)).status, path);
}

test.describe("雛形と系譜", () => {
  test("メンバーが雛形から始めて出すと、主催の系譜に並ぶ", async ({
    page,
    browser,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E 雛形 ${Date.now()}`,
    });
    await openEditor(page);
    await typeIntoEditor(
      page,
      "function setup(){ createCanvas(200,200); } // TEMPLATE_MARKER"
    );
    const templateId = await saveNewSketch(page, "円の雛形", "public");
    await page.goto(`/studios/${id}`);
    await addCollection(page, {
      title: "第 1 回",
      template: `${new URL(page.url()).origin}/s/${templateId}`,
    });

    const target = collection(page, "第 1 回");
    await expect(target.locator("[data-template] a").first()).toHaveText(
      "円の雛形"
    );
    const collectionId =
      (await target.getAttribute("data-collection-id")) ?? "";
    const lineageHref =
      (await target.locator("[data-lineage-link]").getAttribute("href")) ?? "";
    expect(lineageHref).toBe(
      `/studios/${id}/collections/${collectionId}/lineage`
    );
    const invite = await inviteUrl(page);

    // 雛形にできない作品は断る (無い作品)。
    expect(
      await callApi(
        page,
        "PATCH",
        `/api/studios/${id}/collections/${collectionId}`,
        {
          title: "第 1 回",
          template: "NoSuchSketch0001",
        }
      )
    ).toBe(400);

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await joinAsMember(member, id, invite);
      await gotoCollection(member, "第 1 回");
      await formsReady(member);
      const start = collection(member, "第 1 回").locator(
        "[data-start-template]"
      );
      await expect(start).toHaveText("この雛形から始める");
      await start.click();
      const dialog = member.locator("#fork-dialog");
      await expect(dialog.getByRole("textbox", { name: "作品名" })).toHaveValue(
        "円の雛形"
      );
      await expect(
        dialog.getByRole("link", { name: /円の雛形/ })
      ).toHaveAttribute("href", new RegExp(`/${templateId}$`));
      await member.locator("#fork-confirm").click();

      // 行き先はエディタ (作品ページの「派生させる」と同じ)。
      await member.waitForURL(/\/edit\?sketch=/);
      const forkId = new URL(member.url()).searchParams.get("sketch") ?? "";
      expect(forkId).not.toBe("");

      // できた派生をコレクションに出す。
      await gotoCollection(member, "第 1 回", id);
      expect(
        await callApi(
          member,
          "POST",
          `/api/studios/${id}/collections/${collectionId}/entries`,
          { sketch: forkId }
        )
      ).toBe(200);

      // メンバーには系譜のリンクも系譜も無い。
      await expect(
        collection(member, "第 1 回").locator("[data-lineage-link]")
      ).toHaveCount(0);
      expect(await statusOf(member, lineageHref)).toBe(404);

      // 主催の系譜。
      await gotoCollection(page, "第 1 回", id);
      await formsReady(page);
      await collectionMenu(collection(page, "第 1 回"), "系譜");
      await expect(page).toHaveURL(lineageHref);
      await expect(
        page.locator(`[data-lineage-root="${templateId}"]`)
      ).toContainText("円の雛形");
      const row = page.locator(`[data-lineage-sketch="${forkId}"]`);
      await expect(row).toBeVisible();
      await expect(row.locator("[data-submitted-mark]")).toHaveText("出した");
      const response = await page.request.get(lineageHref);
      expect(response.headers()["cache-control"]).toBe("private, no-store");
    } finally {
      await context.close();
    }
  });
});
