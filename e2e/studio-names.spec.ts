/**
 * スタジオの中だけで使う名前 (#538 / ADR 0082)。
 *
 * 確かめる約束:
 *
 * - 主催は設定で名前の入力例を示せ、参加の画面と名乗る欄の見本に出る (形式は強制しない)
 * - メンバーは参加するときと、参加した後のスタジオのページで名乗る・変える・消すことができる
 * - 名前はそのスタジオの所属者にだけ「名前 @login」で見え、所属していない閲覧者 (URL を知る人)
 *   には出ない。主催には名乗っていない人が分かる
 * - 名前は 1 行のプレーンテキスト (改行・制御文字は断る)
 */

import { expect, test } from "@playwright/test";

import { FAKE_SECOND_VIEWER, FAKE_VIEWER } from "./fake-github/viewer";
import { login, openEditor } from "./helpers";
import {
  callApi,
  createStudioAsHost,
  formsReady,
  inviteUrl,
  memberContext,
  openSettings,
} from "./studio-helpers";

test("メンバーは参加するときに名乗れ、名前は所属者にだけ @login を添えて見える", async ({
  page,
  browser,
}) => {
  test.slow();
  const id = await createStudioAsHost(page, {
    title: `E2E 名前 ${Date.now()}`,
  });
  const invite = await inviteUrl(page);

  // 主催が名前の入力例を示す。
  await openSettings(page, id);
  const edit = page.locator("#studio-edit");
  await edit.getByLabel("名前の入力例 (任意)").fill("学籍番号 氏名");
  const saved = page.waitForEvent("load");
  await edit.getByRole("button", { name: "保存" }).click();
  await saved;
  await expect(edit.getByLabel("名前の入力例 (任意)")).toHaveValue(
    "学籍番号 氏名"
  );

  const memberCtx = await memberContext(browser);
  const outsiderCtx = await browser.newContext();
  try {
    // 参加の画面で、入力例を見本にして名乗る。
    const member = await memberCtx.newPage();
    await openEditor(member);
    await login(member);
    await member.goto(invite);
    const name = member.getByLabel("このスタジオの中だけで使う名前 (任意)");
    await expect(name).toHaveAttribute("placeholder", "学籍番号 氏名");
    await name.fill("  1A23 山田 太郎 ");
    await member.getByRole("button", { name: "参加する" }).click();
    await expect(member).toHaveURL(`/studios/${id}`);

    // 所属者 (自分) の名簿には「名前 @login」で出る。名乗る欄には今の名前が入っている。
    const memberRoster = member.locator("#studio-members");
    await expect(memberRoster).toContainText(
      `1A23 山田 太郎 @${FAKE_SECOND_VIEWER.login}`
    );
    await expect(
      member.locator("#studio-my-name input[name='memberName']")
    ).toHaveValue("1A23 山田 太郎");

    // 主催にも見える。名乗っていない主催は @login だけで、自分の欄から名乗れる。
    await page.goto(`/studios/${id}`);
    await formsReady(page);
    await expect(page.locator("#studio-members")).toContainText(
      `1A23 山田 太郎 @${FAKE_SECOND_VIEWER.login}`
    );
    await expect(page.locator("#studio-members [data-unnamed]")).toHaveCount(0);
    await expect(page.locator("#studio-hosts")).toContainText(
      `@${FAKE_VIEWER.login}`
    );
    const myName = page.locator("#studio-my-name");
    await myName.getByLabel(/このスタジオの中だけで使う名前/).fill("小栗 先生");
    const named = page.waitForEvent("load");
    await myName.getByRole("button", { name: "保存" }).click();
    await named;
    await expect(page.locator("#studio-hosts")).toContainText(
      `小栗 先生 @${FAKE_VIEWER.login}`
    );

    // 改行や制御文字は断る (1 行のプレーンテキスト)。
    expect(
      await callApi(page, "PUT", `/api/studios/${id}/name`, {
        name: "山田\n太郎",
      })
    ).toBe(400);
    // 所属していないスタジオでは名乗れない (存在も明かさない 404)。
    expect(
      await callApi(page, "PUT", `/api/studios/NoSuchStudio0000/name`, {
        name: "x",
      })
    ).toBe(404);

    // URL を知る人に見えるスタジオにしても、所属していない人には名前を出さない。
    expect(
      await callApi(page, "PATCH", `/api/studios/${id}`, {
        visibility: "unlisted",
        joinPolicy: "invite",
      })
    ).toBe(200);
    const outsider = await outsiderCtx.newPage();
    await outsider.goto(`/studios/${id}`);
    await expect(outsider.locator("#studio-hosts")).toContainText(
      `@${FAKE_VIEWER.login}`
    );
    await expect(outsider.locator("main")).not.toContainText("小栗 先生");
    await expect(outsider.locator("main")).not.toContainText("山田 太郎");
    await expect(outsider.locator("#studio-my-name")).toHaveCount(0);

    // メンバーが名前を消すと @login だけに戻り、主催には名乗っていないと分かる。
    await member.reload();
    await formsReady(member);
    const mine = member.locator("#studio-my-name");
    await mine.getByLabel(/このスタジオの中だけで使う名前/).fill("");
    const cleared = member.waitForEvent("load");
    await mine.getByRole("button", { name: "保存" }).click();
    await cleared;
    await expect(member.locator("#studio-members")).not.toContainText(
      "山田 太郎"
    );
    await page.reload();
    await expect(
      page
        .locator("#studio-members li")
        .filter({ hasText: FAKE_SECOND_VIEWER.login })
        .locator("[data-unnamed]")
    ).toHaveText("名乗っていません");
  } finally {
    await memberCtx.close();
    await outsiderCtx.close();
  }
});
