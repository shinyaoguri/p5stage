/**
 * スタジオの通報と、運営の制限 (#529 / ADR 0085 の追記)。
 *
 * 主催 (e2e-user) は管理者でもある (`ADMIN_GITHUB_IDS` — playwright.config.ts)。外に開いた
 * スタジオを作り、メンバー (e2e-second) が通報し、主催が管理画面で制限してから解くまでを通す。
 *
 * 確かめる約束:
 *
 * - 外に開いたスタジオには「p5stage が主催するものではない」を示す。招待ページにも
 * - 主催は自分のスタジオを通報できない (導線も出さず、API も断る)。メンバーは通報できる
 * - 管理画面に、作品と混ざって種類「スタジオ」で並び、「制限する」で処分できる
 * - 制限の間: 所属者と主催に帯が出て、説明文は誰にも描かれない。新しい人は招待 URL からも
 *   「参加する」からも参加できない。主催は設定で原文を見られる。今いるメンバーはそのまま
 * - 制限を解けば説明文が戻る
 *
 * 通報がたまって仮に外れる閾値と、作品の通報と数え合わないことは単体テスト
 * (`apps/web/test/moderation-store.test.ts`・`studios-moderation-store.test.ts`) が見る。
 * スタジオはテストごとに作るので、制限を解き忘れても他の spec の行には触らない
 * (それでも finally で解く)。
 */

import { expect, test } from "@playwright/test";

import { login, openEditor } from "./helpers";
import {
  callApi,
  createStudioAsHost,
  freshLogin,
  inviteUrl,
  joinAsMember,
  memberContext,
} from "./studio-helpers";

const DESCRIPTION = "賞品があります。応募は外部のフォームから";

test.describe("スタジオの通報", () => {
  test("メンバーが通報し、運営が制限すると説明文と新しい参加が止まり、解けば戻る", async ({
    page,
    browser,
  }) => {
    const studioId = await createStudioAsHost(page, {
      title: "通報されるスタジオ",
      description: DESCRIPTION,
    });
    const studioPath = `/studios/${studioId}`;
    expect(
      await callApi(page, "PATCH", `/api/studios/${studioId}`, {
        visibility: "unlisted",
        joinPolicy: "open",
      })
    ).toBe(200);
    await page.goto(studioPath);

    // 外に開いたスタジオは、運営の主催ではないことを示す。
    await expect(page.locator("#studio-not-official")).toContainText(
      "p5stage が主催するものではありません"
    );
    await expect(page.locator("#studio-description")).toContainText(
      DESCRIPTION
    );
    // 主催には通報の導線を出さず、API も断る。
    await expect(page.locator("#studio-report-button")).toHaveCount(0);
    expect(
      await callApi(page, "POST", `/api/studios/${studioId}/report`, {
        reason: "spam",
      })
    ).toBe(422);
    const invite = await inviteUrl(page);

    const memberCtx = await memberContext(browser);
    const outsiderCtx = await memberContext(browser, freshLogin());
    try {
      const member = await memberCtx.newPage();
      await joinAsMember(member, studioId, invite);

      // メンバーはページの終わりから通報できる。
      const reportButton = member.locator("#studio-report-button");
      await expect(reportButton).toBeEnabled();
      await reportButton.click();
      const dialog = member.locator("#report-dialog");
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("heading")).toHaveText(
        "このスタジオを通報する"
      );
      const confirm = dialog.locator("#report-confirm");
      await expect(confirm).toBeDisabled();
      await dialog.getByLabel("フィッシング・詐欺").check();
      await dialog.locator("#report-note").fill("説明文の外部フォーム");
      await confirm.click();
      await expect(dialog.locator("#report-done")).toBeVisible();
      await dialog.getByRole("button", { name: "閉じる" }).click();

      // 管理画面に、種類「スタジオ」で並ぶ。
      await page.goto("/admin/reports");
      const item = page.locator(
        `#open-heading ~ ul .report-item[data-studio-id='${studioId}']`
      );
      await expect(item).toHaveAttribute("data-target-type", "studio");
      await expect(item).toContainText("スタジオ");
      await expect(item).toContainText("フィッシング・詐欺 1");
      await expect(item).toContainText("説明文の外部フォーム");
      await expect(item).toContainText("制限していない");

      await item.getByRole("button", { name: "制限する" }).click();
      await expect(page).toHaveURL((url) => url.pathname === "/admin/reports");
      await expect(item).toHaveCount(0);
      const hidden = page.locator(
        `#hidden-heading ~ ul .report-item[data-studio-id='${studioId}']`
      );
      await expect(hidden).toBeVisible();

      try {
        // メンバー: 帯が出て、説明文は描かれない。所属はそのまま。
        await member.goto(studioPath);
        await expect(member.locator("#studio-restricted")).toContainText(
          "運営により制限中"
        );
        await expect(member.locator("#studio-description")).toHaveCount(0);
        await expect(member.locator("#studio-role")).toHaveText(
          "あなたはメンバーです"
        );

        // 主催: 帯が出て、ページには説明文を描かない。設定では原文を見られる。
        await page.goto(studioPath);
        await expect(page.locator("#studio-restricted")).toBeVisible();
        await expect(page.locator("#studio-description")).toHaveCount(0);
        await page.goto(`${studioPath}/settings`);
        await expect(
          page.locator("#studio-description-restricted")
        ).toBeVisible();
        await expect(
          page.locator("#studio-edit-form textarea[name='description']")
        ).toHaveValue(DESCRIPTION);

        // 新しい人: 招待 URL からも「参加する」からも入れない。帯は出さない。
        const outsider = await outsiderCtx.newPage();
        await openEditor(outsider);
        await login(outsider);
        await outsider.goto(invite);
        await expect(outsider.locator("#join-not-official")).toBeVisible();
        await expect(outsider.locator("#join-stopped")).toBeVisible();
        await expect(
          outsider.getByRole("button", { name: "参加する" })
        ).toHaveCount(0);

        await outsider.goto(studioPath);
        await expect(outsider.locator("#studio-join-closed")).toContainText(
          "新しい参加を受け付けていません"
        );
        await expect(outsider.locator("#studio-restricted")).toHaveCount(0);
        await expect(outsider.locator("#studio-description")).toHaveCount(0);
        expect(
          await callApi(outsider, "POST", `/api/studios/${studioId}/join`, {})
        ).toBe(404);
      } finally {
        await page.goto("/admin/reports");
        await hidden.getByRole("button", { name: "制限を解く" }).click();
        await expect(hidden).toHaveCount(0);
      }

      // 制限を解けば、説明文が戻り、帯は消える。
      await member.goto(studioPath);
      await expect(member.locator("#studio-description")).toContainText(
        DESCRIPTION
      );
      await expect(member.locator("#studio-restricted")).toHaveCount(0);
    } finally {
      await memberCtx.close();
      await outsiderCtx.close();
    }
  });
});
