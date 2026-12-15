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
 * - スタジオのコレクションの作品カードは、名乗った人の作者欄を「名前 @login」にし、`@login` を
 *   2 回続けない (#591)。名乗っていない人と所属していない閲覧者には `@login` だけ。長い名前は
 *   名前の側だけを省略して `@login` は切らない。ほかの一覧 (検索) のカードは変えない
 */

import { randomUUID } from "node:crypto";

import { expect, test, type Locator } from "@playwright/test";

import { FAKE_SECOND_VIEWER, FAKE_VIEWER } from "./fake-github/viewer";
import { login, openEditor, saveNewSketch, typeIntoEditor } from "./helpers";
import {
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

/** カードの作者欄に `needle` が何回出るか (表示の文字で数える)。 */
async function occurrences(card: Locator, needle: string): Promise<number> {
  const text = await card.innerText();
  return text.split(needle).length - 1;
}

test("スタジオの作品カードは、名乗った人の作者欄を「名前 @login」の 1 回にし、ほかでは @login だけ", async ({
  page,
  browser,
}) => {
  test.slow();
  const id = await createStudioAsHost(page, {
    title: `E2E カードの名前 ${Date.now()}`,
  });
  await addCollection(page, { title: "お題" });
  const invite = await inviteUrl(page);

  // 40 文字に近い長い名前。カードの欄 (16rem〜) に入り切らない。
  const longName = "1A23 山田 太郎 (情報デザイン学科 メディア表現コース 三年)";
  const word = `e2e${randomUUID().slice(0, 8)}`;
  const namedTitle = `名乗った人の作品 ${word}`;
  const unnamedTitle = "名乗っていない人の作品";
  const unnamedLogin = freshLogin();

  const namedCtx = await memberContext(browser);
  const unnamedCtx = await memberContext(browser, unnamedLogin);
  const outsiderCtx = await browser.newContext();
  try {
    // 名乗って参加し、公開の作品を出す (検索と外の閲覧者に見えるよう、書いてから公開で保存)。
    const named = await namedCtx.newPage();
    await openEditor(named);
    await login(named);
    await named.goto(invite);
    await named
      .getByLabel("このスタジオの中だけで使う名前 (任意)")
      .fill(longName);
    await named.getByRole("button", { name: "参加する" }).click();
    await expect(named).toHaveURL(`/studios/${id}`);
    await openEditor(named);
    await typeIntoEditor(
      named,
      "function setup(){ createCanvas(80,80); background(30); noLoop(); }"
    );
    const namedId = await saveNewSketch(named, namedTitle, "public");
    await named.goto(`/studios/${id}`);
    await addOwn(named, "お題", { id: namedId, title: namedTitle });

    // 名乗らずに参加して出す。
    const unnamed = await unnamedCtx.newPage();
    await joinAsMember(unnamed, id, invite);
    const unnamedId = await saveMemberSketch(unnamed, id, unnamedTitle);
    await addOwn(unnamed, "お題", { id: unnamedId, title: unnamedTitle });

    // 主催 (所属者) が見るカード。名乗った人は「名前 @login」で、@login は 1 回だけ。
    await gotoCollection(page, "お題");
    const namedAuthor = entry(page, "お題", namedTitle).locator(".card-author");
    const full = `${longName} @${FAKE_SECOND_VIEWER.login}`;
    await expect(namedAuthor).toHaveText(full);
    await expect(namedAuthor).toHaveAttribute("title", full);
    expect(
      await occurrences(
        entry(page, "お題", namedTitle),
        `@${FAKE_SECOND_VIEWER.login}`
      )
    ).toBe(1);
    // 入り切らない分は名前の側だけを省略し、@login は欄の中に切れずに収まる。
    const fit = await namedAuthor.evaluate((box) => {
      const name = box.querySelector(".card-author-name");
      const login = box.querySelector(".card-author-login");
      if (name === null || login === null) return null;
      return {
        nameCut: name.scrollWidth > name.clientWidth,
        loginCut: login.scrollWidth > login.clientWidth,
        loginInside:
          login.getBoundingClientRect().right <=
          box.getBoundingClientRect().right + 0.5,
      };
    });
    expect(fit).toEqual({ nameCut: true, loginCut: false, loginInside: true });

    // 名乗っていない人のカードは今のまま @login だけ。
    const unnamedAuthor = entry(page, "お題", unnamedTitle).locator(
      ".card-author"
    );
    await expect(unnamedAuthor).toHaveText(`@${unnamedLogin}`);
    await expect(unnamedAuthor).not.toHaveAttribute("title", /.*/);
    expect(
      await occurrences(entry(page, "お題", unnamedTitle), `@${unnamedLogin}`)
    ).toBe(1);

    // ほかの一覧 (検索) は、名前を見られる所属者が見ても @login だけ。
    await named.goto("/search?q=" + encodeURIComponent(word));
    const found = named.locator("a.card").filter({ hasText: namedTitle });
    await expect(found.locator(".card-author")).toHaveText(
      `@${FAKE_SECOND_VIEWER.login}`
    );
    await expect(named.locator("main")).not.toContainText("山田 太郎");

    // 所属していない閲覧者には名前を出さず、@login だけ。
    expect(
      await callApi(page, "PATCH", `/api/studios/${id}`, {
        visibility: "unlisted",
        joinPolicy: "invite",
      })
    ).toBe(200);
    const outsider = await outsiderCtx.newPage();
    await outsider.goto(`/studios/${id}`);
    await expect(outsider.locator("main")).not.toContainText("山田 太郎");
    await gotoCollection(outsider, "お題");
    await expect(
      entry(outsider, "お題", namedTitle).locator(".card-author")
    ).toHaveText(`@${FAKE_SECOND_VIEWER.login}`);
    await expect(outsider.locator("main")).not.toContainText("山田 太郎");
  } finally {
    await namedCtx.close();
    await unnamedCtx.close();
    await outsiderCtx.close();
  }
});
