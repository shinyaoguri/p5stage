/**
 * スタジオの削除と、メンバーを外す操作 (#364 / ADR 0072)。
 *
 * 確かめる約束:
 *
 * - 主催が設定の「メンバー」でメンバーを外すと、その人は名簿から消え、スタジオが見えなくなる。
 *   出した作品はコレクションに残る
 * - 外した人は招待 URL から参加し直せない (画面は理由を伝え、API に直に送っても断る)
 * - 主催が「外した人」から戻すと、メンバーとして戻る
 * - 作成者がスタジオを削除すると、スタジオのページ・招待 URL は 404、スタジオの一覧から消える
 */

import { expect, test } from "@playwright/test";

import { answerConfirm } from "./helpers";
import {
  STUDIOS_PATH,
  addCollection,
  addOwn,
  callApi,
  createStudioAsHost,
  entry,
  formsReady,
  freshLogin,
  gotoCollection,
  inviteUrl,
  joinAsMember,
  memberContext,
  openSettings,
  saveMemberSketch,
} from "./studio-helpers";

test.describe("メンバーを外す", () => {
  test("主催が外すと招待 URL から戻れず、作品は残り、主催が戻せる", async ({
    page,
    browser,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E メンバーを外す ${Date.now()}`,
    });
    await addCollection(page, { title: "お題" });
    const invite = await inviteUrl(page);
    const token = new URL(invite).pathname.split("/").pop() ?? "";
    const login = freshLogin();

    const context = await memberContext(browser, login);
    try {
      const member = await context.newPage();
      await joinAsMember(member, id, invite);
      const sketch = {
        id: await saveMemberSketch(member, id, "外される人の作品"),
        title: "外される人の作品",
      };
      await addOwn(member, "お題", sketch);
      const memberId = await member.evaluate(async () => {
        const response = await fetch("/api/auth/session");
        const body = (await response.json()) as { user: { id: number } };
        return body.user.id;
      });

      // メンバーは外せない (主催の操作)。
      expect(
        await callApi(
          member,
          "DELETE",
          `/api/studios/${id}/members/${memberId}`
        )
      ).toBe(404);

      // 主催が設定で外す。
      await openSettings(page, id);
      const removal = page.locator("#studio-member-removal");
      const reloaded = page.waitForEvent("load");
      await removal
        .locator("[data-members] li")
        .filter({ hasText: login })
        .getByRole("button", { name: "外す", exact: true })
        .click();
      const message = await answerConfirm(page, "外す");
      expect(message).toContain("参加し直せません");
      await reloaded;
      await formsReady(page);
      await expect(removal.locator("[data-members]")).toHaveCount(0);
      await expect(
        removal.locator("[data-removed-members] li").filter({ hasText: login })
      ).toBeVisible();

      // 外した人の作品はコレクションに残る。
      await gotoCollection(page, "お題", id);
      await expect(entry(page, "お題", sketch.title)).toBeVisible();

      // 外された人には見えず (見える範囲は所属者だけ)、招待 URL からも戻れない。
      const response = await member.goto(`/studios/${id}`);
      expect(response?.status()).toBe(404);
      await member.goto(invite);
      await expect(member.locator("#join-removed")).toBeVisible();
      await expect(
        member.getByRole("button", { name: "参加する" })
      ).toHaveCount(0);
      expect(
        await callApi(member, "POST", `/api/studios/${id}/join`, { token })
      ).toBe(404);

      // 主催が戻すと、メンバーとして戻る。
      await openSettings(page, id);
      const restored = page.waitForEvent("load");
      await removal
        .locator("[data-removed-members] li")
        .filter({ hasText: login })
        .getByRole("button", { name: "戻す" })
        .click();
      await restored;
      await expect(
        removal.locator("[data-members] li").filter({ hasText: login })
      ).toBeVisible();
      await expect(removal.locator("[data-removed-members]")).toHaveCount(0);
      await member.goto(`/studios/${id}`);
      await expect(member.locator("#studio-role")).toHaveText(
        "あなたはメンバーです"
      );
    } finally {
      await context.close();
    }
  });
});

test.describe("スタジオの削除", () => {
  test("作成者が削除すると、ページも招待 URL も 404 になり一覧から消える", async ({
    page,
  }) => {
    const title = `E2E スタジオの削除 ${Date.now()}`;
    const id = await createStudioAsHost(page, { title });
    const invite = await inviteUrl(page);

    await openSettings(page, id);
    await page
      .locator("#studio-delete")
      .getByRole("button", { name: "このスタジオを削除" })
      .click();
    const message = await answerConfirm(page, "削除する");
    expect(message).toContain(
      "出された作品は、作品ページや作者の一覧に残ります"
    );
    await expect(page).toHaveURL(STUDIOS_PATH);
    await expect(page.locator("main")).not.toContainText(title);

    expect((await page.goto(`/studios/${id}`))?.status()).toBe(404);
    expect((await page.goto(`/studios/${id}/settings`))?.status()).toBe(404);
    expect((await page.goto(invite))?.status()).toBe(404);
    await page.goto(STUDIOS_PATH);
    // 消したスタジオには何も書けない (2 度目の削除も 404)。
    expect(await callApi(page, "DELETE", `/api/studios/${id}`)).toBe(404);
  });
});
