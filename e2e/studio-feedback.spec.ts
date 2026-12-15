/**
 * スタジオに出した行への感想 (#535 / ADR 0120)。
 *
 * 確かめる約束:
 *
 * - 所属者は作品カードの「感想」からダイアログを開き、書いて読める。書いた後はカードの件数が
 *   変わり、ほかの所属者が開くと読める
 * - 他人の感想は、主催は消せる。メンバーは消せない (導線を出さず、API も断る) が通報できる
 * - 外に開いたスタジオで行が見える非所属者にも、感想は件数も見せない (ボタンを出さず、API は 404)
 *
 * 誰が読めるか (準備中・主催だけのコレクション・閉じたスタジオ)・取り下げで隠れて出し直しで
 * 戻ること・処分中の感想を本人にだけ見せることは単体テスト
 * (`apps/web/test/studios-feedback.test.ts`・`studios-feedback-store.test.ts`) が見る。
 */

import { expect, test, type Page } from "@playwright/test";

import { answerConfirm, login, openEditor } from "./helpers";
import {
  addCollection,
  addOwn,
  callApi,
  createStudioAsHost,
  entry,
  freshLogin,
  gotoCollection,
  inviteUrl,
  joinAsMember,
  memberContext,
  saveMemberSketch,
} from "./studio-helpers";

const COLLECTION = "第 1 回";
const SKETCH_TITLE = "感想をもらう作品";

/** 作品カードの「感想」ボタン。 */
function feedbackButton(page: Page) {
  return entry(page, COLLECTION, SKETCH_TITLE).locator(
    "button[data-feedback-open]"
  );
}

/** 感想のダイアログを開き、一覧を読み終えるまで待つ。 */
async function openFeedback(page: Page) {
  const button = feedbackButton(page);
  await expect(button).toBeEnabled();
  await button.click();
  const dialog = page.locator("#studio-feedback-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe("スタジオの感想", () => {
  test("所属者どうしで書いて読め、主催は他人の感想を消せ、非所属者には見せない", async ({
    page,
    browser,
  }) => {
    test.slow();
    const studioId = await createStudioAsHost(page, {
      title: `E2E 感想 ${Date.now()}`,
    });
    // 外に開いたスタジオ (非所属者にも公開作品の行は見える)。
    expect(
      await callApi(page, "PATCH", `/api/studios/${studioId}`, {
        visibility: "unlisted",
        joinPolicy: "invite",
      })
    ).toBe(200);
    await page.goto(`/studios/${studioId}`);
    await addCollection(page, { title: COLLECTION });
    const invite = await inviteUrl(page);

    const memberCtx = await memberContext(browser);
    const outsiderCtx = await memberContext(browser, freshLogin());
    try {
      const member = await memberCtx.newPage();
      await joinAsMember(member, studioId, invite);
      const sketchId = await saveMemberSketch(
        member,
        studioId,
        SKETCH_TITLE,
        "public"
      );
      await addOwn(member, COLLECTION, { id: sketchId, title: SKETCH_TITLE });
      const collectionId =
        (await entry(member, COLLECTION, SKETCH_TITLE)
          .locator("[data-feedback-open]")
          .getAttribute("data-collection-id")) ?? "";
      const listPath = `/api/studios/${studioId}/collections/${collectionId}/entries/${sketchId}/feedback`;

      // 主催が書く。書いた後はカードの件数が変わる。
      await gotoCollection(page, COLLECTION);
      await expect(feedbackButton(page)).toHaveText("感想を書く");
      let dialog = await openFeedback(page);
      await expect(dialog.locator("[data-feedback-empty]")).toBeVisible();
      await dialog
        .locator("[data-feedback-input]")
        .fill("円の動きが気持ちいい。\n色の変化もゆっくりで良い");
      await dialog.locator("[data-feedback-send]").click();
      await expect(dialog.locator("[data-feedback-item]")).toHaveCount(1);
      await expect(dialog.locator("[data-feedback-body]")).toHaveText(
        "円の動きが気持ちいい。\n色の変化もゆっくりで良い"
      );
      await expect(feedbackButton(page)).toHaveText("感想 1");
      await dialog.getByRole("button", { name: "閉じる" }).click();

      // メンバーが読む。主催の感想は消せないが通報でき、自分の感想を書ける。
      await member.reload();
      await expect(feedbackButton(member)).toHaveText("感想 1");
      dialog = await openFeedback(member);
      const hostItem = dialog.locator("[data-feedback-item]").first();
      await expect(hostItem).toContainText("@e2e-user");
      await expect(hostItem.locator("[data-feedback-delete]")).toHaveCount(0);
      await expect(hostItem.locator("[data-feedback-report]")).toBeVisible();
      const hostFeedbackId =
        (await hostItem.getAttribute("data-feedback-id")) ?? "";
      expect(
        await callApi(
          member,
          "DELETE",
          `/api/studios/${studioId}/feedback/${hostFeedbackId}`
        )
      ).toBe(403);
      await dialog
        .locator("[data-feedback-input]")
        .fill("ありがとうございます");
      await dialog.locator("[data-feedback-send]").click();
      await expect(dialog.locator("[data-feedback-item]")).toHaveCount(2);
      await expect(feedbackButton(member)).toHaveText("感想 2");

      // 非所属者: 公開作品の行は見えるが、感想は件数も見せず、API も無いと答える。
      const outsider = await outsiderCtx.newPage();
      await gotoCollection(outsider, COLLECTION, studioId);
      await expect(entry(outsider, COLLECTION, SKETCH_TITLE)).toBeVisible();
      await expect(feedbackButton(outsider)).toHaveCount(0);
      expect(await callApi(outsider, "GET", listPath)).toBe(401);
      await openEditor(outsider);
      await login(outsider);
      await gotoCollection(outsider, COLLECTION, studioId);
      await expect(feedbackButton(outsider)).toHaveCount(0);
      expect(await callApi(outsider, "GET", listPath)).toBe(404);
      expect(
        await callApi(outsider, "POST", listPath, { body: "外から" })
      ).toBe(404);

      // 主催はメンバーの感想を消せる。
      await page.reload();
      dialog = await openFeedback(page);
      const memberItem = dialog
        .locator("[data-feedback-item]")
        .filter({ hasText: "ありがとうございます" });
      await memberItem.locator("[data-feedback-delete]").click();
      await answerConfirm(page, "消す");
      await expect(dialog.locator("[data-feedback-item]")).toHaveCount(1);
      await expect(feedbackButton(page)).toHaveText("感想 1");
    } finally {
      await memberCtx.close();
      await outsiderCtx.close();
    }
  });
});
