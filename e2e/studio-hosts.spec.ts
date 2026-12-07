/**
 * 共同主催 (#271)。
 *
 * 確かめる約束:
 *
 * - 作成者が名簿でメンバーを「主催にする」と、その人は主催の操作 (コレクションを足すなど)
 *   ができるようになる。主催用の招待 URL は無く、メンバーからの昇格でだけ迎える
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
  formsReady,
  inviteUrl,
  joinAsMember,
  memberContext,
  saveMemberSketch,
} from "./studio-helpers";

/** ログインしている人の利用者 ID (`users.id`)。 */
async function sessionUserId(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const response = await fetch("/api/auth/session");
    const body = (await response.json()) as { user: { id: number } };
    return body.user.id;
  });
}

/** 名簿の、ある人の行。 */
function rosterRow(page: Page, login: string) {
  return page
    .locator("[data-studio-roster] .member-list li")
    .filter({ hasText: login });
}

/** 名簿のボタンを押し、確かめのダイアログに答える。描き直されるのを待つ。 */
async function pressRosterButton(
  page: Page,
  login: string,
  name: string
): Promise<string> {
  await formsReady(page);
  let message = "";
  page.once("dialog", (dialog) => {
    message = dialog.message();
    void dialog.accept();
  });
  const reloaded = page.waitForEvent("load");
  await rosterRow(page, login).getByRole("button", { name }).click();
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

      // メンバーのうちは、名簿に立場を変えるボタンは出ない。
      await expect(
        member.locator("[data-studio-roster] button[data-host-change]")
      ).toHaveCount(0);

      // 作成者の名簿: 自分の行には「作成者」の印だけ、メンバーの行に「主催にする」。
      await page.reload();
      const ownerRow = rosterRow(page, FAKE_VIEWER.login);
      await expect(ownerRow.locator("[data-owner-mark]")).toHaveText("作成者");
      await expect(ownerRow.getByRole("button")).toHaveCount(0);
      const message = await pressRosterButton(
        page,
        FAKE_SECOND_VIEWER.login,
        "主催にする"
      );
      expect(message).toContain("主催にします");
      await expect(page.locator("#studio-hosts")).toContainText(
        FAKE_SECOND_VIEWER.login
      );
      await expect(
        rosterRow(page, FAKE_SECOND_VIEWER.login).getByRole("button", {
          name: "主催から外す",
        })
      ).toBeVisible();

      // 共同主催は主催の操作ができる。
      await member.reload();
      await expect(member.locator("#studio-role")).toHaveText(
        "あなたは主催です"
      );
      await addCollection(member, { title: "共同主催が足した回" });

      // 共同主催の名簿: 自分の行の「主催を降りる」だけ。作成者の行には何も出ない。
      await expect(
        member.locator("[data-studio-roster] button[data-host-change]")
      ).toHaveCount(1);
      await expect(
        rosterRow(member, FAKE_VIEWER.login).getByRole("button")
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
      const stepDown = await pressRosterButton(
        member,
        FAKE_SECOND_VIEWER.login,
        "主催を降りる"
      );
      expect(stepDown).toContain("主催を降ります");
      await expect(member.locator("#studio-role")).toHaveText(
        "あなたはメンバーです"
      );
      await expect(member.locator("#studio-members")).toContainText(
        FAKE_SECOND_VIEWER.login
      );
      await expect(entry(member, "お題", sketch.title)).toBeVisible();
      // メンバーに戻った人は、自分を主催に戻せない。
      expect(
        await callApi(member, "PUT", `${membersPath}/${memberId}`, {
          role: "host",
        })
      ).toBe(404);

      // 作成者がもう一度主催にしてから、外す。
      await page.reload();
      await pressRosterButton(page, FAKE_SECOND_VIEWER.login, "主催にする");
      const removed = await pressRosterButton(
        page,
        FAKE_SECOND_VIEWER.login,
        "主催から外す"
      );
      expect(removed).toContain("主催から外します");
      await expect(page.locator("#studio-members")).toContainText(
        FAKE_SECOND_VIEWER.login
      );
      await expect(page.locator("#studio-hosts")).not.toContainText(
        FAKE_SECOND_VIEWER.login
      );
      await member.reload();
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
