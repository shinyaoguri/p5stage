/**
 * エディタからスタジオへ作品を出す (#277 / ADR 0059)。
 *
 * 確かめる約束:
 *
 * - 「共有」の「スタジオへ出す」で、所属するスタジオのコレクションへ出せる
 * - 保存してから出す。保存前の作品は、ダイアログで選んだ公開範囲で作ってから出す
 * - 出した後に保存し直すと「出した版より新しい保存があります」と示し、「出し直す」で版を進める
 * - 候補の API は、自分の作品でなければ 404 (エディタから出せるのは自分の作品だけ)
 * - 締切で受付を終えたコレクション (#530) は選ばせず理由を添え、公開作品だけのコレクション
 *   (#532) は限定公開のままでは出させず、公開範囲を切り替えると出せる
 */

import { expect, test, type Page } from "@playwright/test";

import {
  openEditor,
  openShareMenu,
  saveAgain,
  saveButton,
  setProjectName,
  toasts,
  typeIntoEditor,
} from "./helpers";
import {
  addCollection,
  createStudioAsHost,
  entry,
  freshLogin,
  gotoCollection,
  inviteUrl,
  joinAsMember,
  memberContext,
} from "./studio-helpers";

function sketchCode(marker: string): string {
  return `function setup(){ createCanvas(120,120); background(20); noLoop(); } // ${marker}`;
}

/** 「スタジオへ出す」を開き、候補が並ぶまで待つ。 */
async function openSubmitDialog(page: Page): Promise<void> {
  await openShareMenu(page);
  await page.locator("#studio-submit").click();
  const dialog = page.locator("#studio-submit-dialog");
  await expect(dialog).toBeVisible();
  await expect(
    dialog.locator("input[name='collection']").first()
  ).toBeAttached();
}

/** 候補のコレクション 1 つ。同じ名前のコレクションが他のスタジオにもありうるので、スタジオで絞る。 */
function option(page: Page, studioId: string, title: string) {
  return page
    .locator(
      `#studio-submit-dialog fieldset[data-studio-id="${studioId}"] .studio-submit-option`
    )
    .filter({ hasText: title });
}

test.describe("エディタからスタジオへ出す", () => {
  test("保存前の作品を保存して出し、保存し直したら出し直す", async ({
    page,
    browser,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E エディタから出す ${Date.now()}`,
    });
    await addCollection(page, { title: "課題" });
    const invite = await inviteUrl(page);

    // 使い捨ての利用者にする (所属するスタジオがこれだけで、最初の候補が選ばれていることを見る)。
    const member = await memberContext(browser, freshLogin());
    try {
      const editor = await member.newPage();
      await joinAsMember(editor, id, invite);
      await openEditor(editor);
      await typeIntoEditor(editor, sketchCode("FIRST_MARKER"));
      const title = "エディタから出した作品";
      await setProjectName(editor, title);

      // 保存前の作品は、公開範囲とライセンスを選んで保存してから出す。
      await openSubmitDialog(editor);
      const dialog = editor.locator("#studio-submit-dialog");
      await expect(dialog.locator("#studio-submit-save-note")).toContainText(
        "まだ保存していません"
      );
      await expect(dialog.locator("#studio-submit-visibility")).toHaveValue(
        "unlisted"
      );
      await expect(option(editor, id, "課題")).toHaveAttribute(
        "data-state",
        "none"
      );
      await expect(option(editor, id, "課題").locator("input")).toBeChecked();
      await expect(dialog.locator("#studio-submit-confirm")).toHaveText("出す");
      await dialog.locator("#studio-submit-confirm").click();
      await expect(dialog).toBeHidden();
      await expect(
        toasts(editor, "success").filter({ hasText: "「課題」に出しました" })
      ).toContainText("提出済み");
      await expect(saveButton(editor)).toHaveAttribute(
        "data-save-status",
        "saved"
      );
      const sketchId = new URL(editor.url()).searchParams.get("sketch") ?? "";
      expect(sketchId).toMatch(/^[A-Za-z0-9_-]{16}$/);

      // 知らせの「コレクションを開く」は、出したコレクションのページを別のタブで開く (#917)。
      const opened = editor.context().waitForEvent("page");
      await editor.locator("#studio-submit-open").click();
      const collectionTab = await opened;
      await expect(collectionTab.locator("#collection-title")).toHaveText(
        "課題"
      );
      await expect(entry(collectionTab, "課題", title)).toBeVisible();
      await collectionTab.close();

      // 出した作品はコレクションのページに並ぶ。
      await gotoCollection(page, "課題", id);
      await expect(entry(page, "課題", title)).toBeVisible();

      // 今の版を出していれば、押せない。
      await openSubmitDialog(editor);
      await expect(option(editor, id, "課題")).toHaveAttribute(
        "data-state",
        "submitted"
      );
      await expect(dialog.locator("#studio-submit-save-note")).toBeHidden();
      await expect(dialog.locator("#studio-submit-confirm")).toBeDisabled();
      await dialog.getByRole("button", { name: "やめる" }).click();

      // 保存し直すと、出した版より新しい保存があると示し、出し直せる。
      await typeIntoEditor(editor, sketchCode("SECOND_MARKER"));
      await saveAgain(editor);
      await openSubmitDialog(editor);
      await expect(option(editor, id, "課題")).toHaveAttribute(
        "data-state",
        "stale"
      );
      await expect(option(editor, id, "課題")).toContainText(
        "提出済み (出した版より新しい保存があります)"
      );
      await option(editor, id, "課題").locator("input").check();
      await expect(dialog.locator("#studio-submit-confirm")).toHaveText(
        "出し直す"
      );
      await dialog.locator("#studio-submit-confirm").click();
      await expect(
        toasts(editor, "success").filter({
          hasText: "「課題」に出し直しました",
        })
      ).toBeVisible();

      // 出し直した後は、今の版を出している。
      await openSubmitDialog(editor);
      await expect(option(editor, id, "課題")).toHaveAttribute(
        "data-state",
        "submitted"
      );
      await dialog.getByRole("button", { name: "やめる" }).click();

      // 保存していない変更があれば、保存してから出し直す。
      await typeIntoEditor(editor, sketchCode("THIRD_MARKER"));
      await openSubmitDialog(editor);
      await expect(dialog.locator("#studio-submit-save-note")).toContainText(
        "保存していない変更があります"
      );
      await option(editor, id, "課題").locator("input").check();
      await dialog.locator("#studio-submit-confirm").click();
      await expect(dialog).toBeHidden();
      await expect(saveButton(editor)).toHaveAttribute(
        "data-save-status",
        "saved"
      );
      await openSubmitDialog(editor);
      await expect(option(editor, id, "課題")).toHaveAttribute(
        "data-state",
        "submitted"
      );

      // 候補の API は、自分の作品でなければ 404。
      const status = await page.evaluate(
        async (path) => (await fetch(path)).status,
        `/api/studios/submit-targets?sketch=${sketchId}`
      );
      expect(status).toBe(404);
      const response = await editor.request.get(
        `/api/studios/submit-targets?sketch=${sketchId}`
      );
      expect(response.status()).toBe(200);
      expect(response.headers()["cache-control"]).toBe("private, no-store");
    } finally {
      await member.close();
    }
  });
});

test.describe("コレクションの受付の規則 (#530 / #532)", () => {
  test("締切で受付を終えたコレクションは選べず、公開作品だけのコレクションは公開にすると出せる", async ({
    page,
    browser,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E エディタと受付の規則 ${Date.now()}`,
    });
    await addCollection(page, {
      title: "終えた回",
      deadline: "2020-01-01T00:00",
      closeAtDeadline: true,
    });
    await addCollection(page, { title: "公開作品の回", publicOnly: true });
    const invite = await inviteUrl(page);

    const member = await memberContext(browser, freshLogin());
    try {
      const editor = await member.newPage();
      await joinAsMember(editor, id, invite);
      await openEditor(editor);
      await typeIntoEditor(editor, sketchCode("RULES_MARKER"));
      await setProjectName(editor, "規則を確かめる作品");

      await openSubmitDialog(editor);
      const dialog = editor.locator("#studio-submit-dialog");
      await expect(option(editor, id, "終えた回")).toContainText(
        "締切で受付を終えました"
      );
      await expect(
        option(editor, id, "終えた回").locator("input")
      ).toBeDisabled();

      // 保存前の作品は限定公開が既定。公開作品だけのコレクションには出させない。
      await option(editor, id, "公開作品の回").locator("input").check();
      await expect(dialog.locator("[data-public-only-note]")).toContainText(
        "公開に切り替えると出せます"
      );
      await expect(dialog.locator("#studio-submit-confirm")).toBeDisabled();

      // 公開にすると出せる。
      await dialog.locator("#studio-submit-visibility").selectOption("public");
      await expect(dialog.locator("[data-public-only-note]")).toHaveCount(0);
      await expect(dialog.locator("#studio-submit-confirm")).toBeEnabled();
      await dialog.locator("#studio-submit-confirm").click();
      await expect(
        toasts(editor, "success").filter({
          hasText: "「公開作品の回」に出しました",
        })
      ).toBeVisible();
    } finally {
      await member.close();
    }
  });
});
