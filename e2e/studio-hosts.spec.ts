/**
 * 共同主催 (#271)。
 *
 * 確かめる約束:
 *
 * - 作成者が設定ページでメンバーを「主催にする」と、その人は主催の操作 (コレクションを
 *   足すなど) ができるようになる。主催用の招待 URL は無く、メンバーからの昇格でだけ迎える
 * - 立場を変えるボタンは設定ページの「主催」「メンバー」の欄にだけ出し、スタジオページの
 *   名簿には出さない (#578 / ADR 0063 の追記)
 * - 共同主催には、ほかの人の立場を変えるボタンは出ない。API に直に送っても 404。
 *   作成者は誰からも外されない
 * - 共同主催は自分で「主催を降りる」と、メンバーに戻る。出した作品と所属はそのまま
 * - 作成者は共同主催を「主催から外す」ことができる
 */

import { expect, test, type Page } from "@playwright/test";

import { FAKE_SECOND_VIEWER, FAKE_VIEWER } from "./fake-github/viewer";
import {
  addCollection,
  addOwn,
  callApi,
  createStudioAsHost,
  entry,
  gotoCollection,
  gotoStudio,
  inviteUrl,
  joinAsMember,
  memberContext,
  openSettings,
  saveMemberSketch,
} from "./studio-helpers";
import { answerConfirm } from "./helpers";

/** ログインしている人の利用者 ID (`users.id`)。 */
async function sessionUserId(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const response = await fetch("/api/auth/session");
    const body = (await response.json()) as { user: { id: number } };
    return body.user.id;
  });
}

/** 設定ページの「主催」「メンバー」の欄の、ある人の行。 */
function personRow(page: Page, login: string) {
  return page
    .locator("[data-hosts] li, [data-members] li")
    .filter({ hasText: login });
}

/**
 * 設定ページで、ある人の行の立場を変えるボタンを押し、確かめのダイアログに答える。
 * 描き直されるのを待つ。
 */
async function pressHostButton(
  page: Page,
  studioId: string,
  login: string,
  name: string
): Promise<string> {
  await openSettings(page, studioId);
  const reloaded = page.waitForEvent("load");
  await personRow(page, login).getByRole("button", { name }).click();
  const message = await answerConfirm(page, name);
  await reloaded;
  return message;
}

test.describe("共同主催", () => {
  test("作成者がメンバーを主催にし、共同主催は降りられ、作成者は外せる", async ({
    page,
    browser,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E 共同主催 ${Date.now()}`,
    });
    const membersPath = `/api/studios/${id}/members`;
    await addCollection(page, { title: "お題" });
    const invite = await inviteUrl(page);
    const ownerId = await sessionUserId(page);

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await joinAsMember(member, id, invite);
      const memberId = await sessionUserId(member);
      const sketch = {
        id: await saveMemberSketch(member, id, "共同主催の作品"),
        title: "共同主催の作品",
      };
      await addOwn(member, "お題", sketch);

      // スタジオページの名簿には、誰が見ても立場を変えるボタンは出ない (設定ページへ — #578)。
      await gotoStudio(member);
      await expect(
        member.locator("[data-studio-roster] button[data-host-change]")
      ).toHaveCount(0);
      await page.reload();
      await expect(
        page.locator("[data-studio-roster] button[data-host-change]")
      ).toHaveCount(0);

      // 作成者の設定ページ: 自分の行には「作成者」の印だけ、メンバーの行に「主催にする」。
      await openSettings(page, id);
      const ownerRow = personRow(page, FAKE_VIEWER.login);
      await expect(ownerRow.locator("[data-owner-mark]")).toHaveText("作成者");
      await expect(ownerRow.getByRole("button")).toHaveCount(0);
      const message = await pressHostButton(
        page,
        id,
        FAKE_SECOND_VIEWER.login,
        "主催にする"
      );
      expect(message).toContain("主催にします");
      await expect(page.locator("[data-hosts]")).toContainText(
        FAKE_SECOND_VIEWER.login
      );
      await expect(
        personRow(page, FAKE_SECOND_VIEWER.login).getByRole("button", {
          name: "主催から外す",
        })
      ).toBeVisible();
      await page.goto(`/studios/${id}`);
      await expect(page.locator("#studio-hosts")).toContainText(
        FAKE_SECOND_VIEWER.login
      );

      // 共同主催は主催の操作ができる。
      await member.reload();
      await expect(member.locator("#studio-role")).toHaveText(
        "あなたは主催です"
      );
      await addCollection(member, { title: "共同主催が足した回" });

      // 共同主催の設定ページ: 自分の行の「主催を降りる」だけ。作成者の行には何も出ない。
      await openSettings(member, id);
      await expect(member.locator("button[data-host-change]")).toHaveCount(1);
      await expect(
        personRow(member, FAKE_VIEWER.login).getByRole("button")
      ).toHaveCount(0);

      // 直に送っても、作成者は外せず、主催にする操作もできない。
      expect(
        await callApi(member, "PUT", `${membersPath}/${ownerId}`, {
          role: "member",
        })
      ).toBe(404);
      expect(
        await callApi(member, "PUT", `${membersPath}/${memberId}`, {
          role: "host",
        })
      ).toBe(404);
      // 作成者は自分も外せない。
      expect(
        await callApi(page, "PUT", `${membersPath}/${ownerId}`, {
          role: "member",
        })
      ).toBe(404);

      // 共同主催が降りる。メンバーに戻り、出した作品と所属はそのまま。
      const stepDown = await pressHostButton(
        member,
        id,
        FAKE_SECOND_VIEWER.login,
        "主催を降りる"
      );
      expect(stepDown).toContain("主催を降ります");
      await member.goto(`/studios/${id}`);
      await expect(member.locator("#studio-role")).toHaveText(
        "あなたはメンバーです"
      );
      await expect(member.locator("#studio-members")).toContainText(
        FAKE_SECOND_VIEWER.login
      );
      await gotoCollection(member, "お題");
      await expect(entry(member, "お題", sketch.title)).toBeVisible();
      // メンバーに戻った人は、自分を主催に戻せない。
      expect(
        await callApi(member, "PUT", `${membersPath}/${memberId}`, {
          role: "host",
        })
      ).toBe(404);

      // 作成者がもう一度主催にしてから、外す。
      await pressHostButton(page, id, FAKE_SECOND_VIEWER.login, "主催にする");
      const removed = await pressHostButton(
        page,
        id,
        FAKE_SECOND_VIEWER.login,
        "主催から外す"
      );
      expect(removed).toContain("主催から外します");
      await expect(page.locator("[data-members]")).toContainText(
        FAKE_SECOND_VIEWER.login
      );
      await page.goto(`/studios/${id}`);
      await expect(page.locator("#studio-members")).toContainText(
        FAKE_SECOND_VIEWER.login
      );
      await expect(page.locator("#studio-hosts")).not.toContainText(
        FAKE_SECOND_VIEWER.login
      );
      await gotoStudio(member);
      await expect(member.locator("#studio-role")).toHaveText(
        "あなたはメンバーです"
      );
    } finally {
      await context.close();
    }
  });

  test("主催の立場の変更は、形の違う値を 400 / 404 で断る", async ({
    page,
  }) => {
    const id = await createStudioAsHost(page, {
      title: `E2E 共同主催の入力 ${Date.now()}`,
    });
    const ownerId = await sessionUserId(page);
    expect(
      await callApi(page, "PUT", `/api/studios/${id}/members/${ownerId}`, {
        role: "owner",
      })
    ).toBe(400);
    expect(
      await callApi(page, "PUT", `/api/studios/${id}/members/abc`, {
        role: "host",
      })
    ).toBe(404);
    // 所属していない人は主催にできない (所属の行を作らない)。
    expect(
      await callApi(page, "PUT", `/api/studios/${id}/members/99999999`, {
        role: "host",
      })
    ).toBe(404);
  });
});
