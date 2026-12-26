/**
 * 「主催だけ」のコレクションと「コードを隠す」ピック (#273 / ADR 0055)。
 *
 * 確かめる約束:
 *
 * - 主催だけのコレクションでは、メンバーは自分が出した作品だけを見る。主催は全部を見る。
 *   主催が「メンバーに見せる」を押すと一斉に見える
 * - 主催だけのコレクションへ公開の作品を出すときは知らせる。出すことは止めない
 * - 主催は限定公開の作品を「コードを隠す」で置ける。カードは作品ページへのリンクを
 *   持たず、動きは大きく見る枠 (#918) で見せる。公開の作品や、メンバーの出す作品には付けられない
 */

import { expect, test } from "@playwright/test";

import { answerConfirm, openEditor, saveNewSketch } from "./helpers";
import {
  addCollection,
  addOwn,
  callApi,
  collection,
  collectionMenu,
  createStudioAsHost,
  entry,
  formsReady,
  freshLogin,
  gotoCollection,
  inviteUrl,
  joinAsMember,
  memberContext,
  chooseSketch,
  openEntryPanel,
  saveMemberSketch,
} from "./studio-helpers";

test.describe("主催だけのコレクション", () => {
  test("メンバーは自分の作品だけを見て、主催が見せると一斉に見える", async ({
    page,
    browser,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E 主催だけ ${Date.now()}`,
    });
    await addCollection(page, { title: "試験", hostsOnly: true });
    await expect(
      collection(page, "試験").locator("[data-hosts-only-mark]")
    ).toHaveText("主催だけが見ています");
    const invite = await inviteUrl(page);

    const contextA = await memberContext(browser);
    const contextB = await memberContext(browser, freshLogin());
    try {
      const memberA = await contextA.newPage();
      await joinAsMember(memberA, id, invite);
      const answerA = {
        id: await saveMemberSketch(memberA, id, "A の答案"),
        title: "A の答案",
      };
      await addOwn(memberA, "試験", answerA);
      await expect(
        collection(memberA, "試験").locator("[data-hosts-only-note]")
      ).toContainText("見えているのはあなたが出した作品だけです");

      // 公開の作品を出そうとすると知らせる。断れば出さず、受ければ出す。
      const publicA = await saveMemberSketch(
        memberA,
        id,
        "A の公開作品",
        "public"
      );
      await gotoCollection(memberA, "試験");
      const panel = await openEntryPanel(collection(memberA, "試験"));
      await chooseSketch(panel, publicA);
      await panel.getByRole("button", { name: "出す", exact: true }).click();
      expect(await answerConfirm(memberA, "やめる")).toContain(
        "作品そのものは誰でも見られます"
      );
      await expect(entry(memberA, "試験", "A の公開作品")).toHaveCount(0);
      await panel.getByRole("button", { name: "出す", exact: true }).click();
      await answerConfirm(memberA, "このまま出す");
      await expect(entry(memberA, "試験", "A の公開作品")).toBeVisible();

      // もう 1 人のメンバー: 自分の作品だけが見え、A の作品 (公開でも) は見えない。
      const memberB = await contextB.newPage();
      await joinAsMember(memberB, id, invite);
      const answerB = {
        id: await saveMemberSketch(memberB, id, "B の答案"),
        title: "B の答案",
      };
      await addOwn(memberB, "試験", answerB);
      await expect(entry(memberB, "試験", "A の答案")).toHaveCount(0);
      await expect(entry(memberB, "試験", "A の公開作品")).toHaveCount(0);
      await expect(
        memberB.locator(`[data-sketch-id="${answerA.id}"]`)
      ).toHaveCount(0);
      // メンバーは見せる操作をできない (存在も漏らさない 404)。
      const cid =
        (await collection(memberB, "試験").getAttribute(
          "data-collection-id"
        )) ?? "";
      expect(
        await callApi(
          memberB,
          "POST",
          `/api/studios/${id}/collections/${cid}/reveal`
        )
      ).toBe(404);

      // 主催は全部を見る。「メンバーに見せる」で一斉に見せる。
      await gotoCollection(page, "試験");
      await formsReady(page);
      for (const title of ["A の答案", "A の公開作品", "B の答案"]) {
        await expect(entry(page, "試験", title)).toBeVisible();
      }
      await collectionMenu(collection(page, "試験"), "メンバーに見せる");
      const revealMessage = await answerConfirm(page, "見せる");
      await expect(
        collection(page, "試験").locator("[data-hosts-only-mark]")
      ).toHaveCount(0);
      expect(revealMessage).toContain("メンバー全員に見せます");

      await memberB.reload();
      await expect(entry(memberB, "試験", "A の答案")).toBeVisible();
      await expect(
        collection(memberB, "試験").locator("[data-hosts-only-note]")
      ).toHaveCount(0);
    } finally {
      await contextA.close();
      await contextB.close();
    }
  });
});

test.describe("コードを隠すピック", () => {
  test("限定公開の作品を動きだけで置き、作品ページへの導線を出さない", async ({
    page,
    browser,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E コードを隠す ${Date.now()}`,
    });
    // 1 つの作品ごとにエディタを開き直す (同じ画面で続けて保存すると公開範囲の設定が効かない)。
    await openEditor(page);
    const puzzle = await saveNewSketch(page, "動きの出題", "unlisted");
    await openEditor(page);
    const sample = await saveNewSketch(page, "公開の見本", "public");
    await page.goto(`/studios/${id}`);
    await addCollection(page, { title: "出題" });
    const cid =
      (await collection(page, "出題").getAttribute("data-collection-id")) ?? "";
    const invite = await inviteUrl(page);

    // 付けられるのは限定公開の作品だけ。公開の作品を選んでいる間は押せない。
    await gotoCollection(page, "出題");
    const panel = await openEntryPanel(collection(page, "出題"));
    const hideCode = panel.getByLabel(/コードを隠す/);
    await expect(hideCode).toBeDisabled();
    await chooseSketch(panel, sample);
    await expect(hideCode).toBeDisabled();
    await chooseSketch(panel, puzzle);
    await expect(hideCode).toBeEnabled();
    await hideCode.check();
    await panel.getByRole("button", { name: "置く" }).click();

    const card = entry(page, "出題", "動きの出題");
    await expect(card.locator("[data-code-hidden-mark]")).toHaveText(
      "コードは伏せてあります"
    );

    // 置き直すときは、前の置き方 (コードを隠す) が付いたまま開く。外れたまま送って
    // 隠していたコードを見せてしまわない (#397)。
    const again = await openEntryPanel(collection(page, "出題"));
    await chooseSketch(again, puzzle);
    await expect(again.getByLabel(/コードを隠す/)).toBeChecked();
    const replaced = page.waitForEvent("load");
    await again.getByRole("button", { name: "置き直す" }).click();
    await replaced;
    await expect(card.locator("[data-code-hidden-mark]")).toBeVisible();

    // 公開の作品には API でも付けられない。
    expect(
      await callApi(
        page,
        "POST",
        `/api/studios/${id}/collections/${cid}/entries`,
        {
          sketch: sample,
          hideCode: true,
        }
      )
    ).toBe(400);

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await joinAsMember(member, id, invite);
      await gotoCollection(member, "出題");
      const hidden = entry(member, "出題", "動きの出題");
      await expect(hidden.locator("[data-code-hidden-mark]")).toBeVisible();
      // 作品ページへのリンクも、置いた版へのリンクも無い。コレクションのページのタイルは
      // ホバー再生もしない (ADR 0019)。動きは大きく見る枠で見せる (#918 —
      // studio-collection-focus.spec.ts)。
      await expect(hidden.locator("a")).toHaveCount(0);
      await expect(member.locator(`a[href*="${puzzle}"]`)).toHaveCount(0);
      await expect(hidden.locator(".card")).not.toHaveAttribute(
        "data-play-sketch"
      );

      // メンバーが出す作品には付けられない。
      const own = await saveMemberSketch(member, id, "メンバーの作品");
      expect(
        await callApi(
          member,
          "POST",
          `/api/studios/${id}/collections/${cid}/entries`,
          { sketch: own, hideCode: true }
        )
      ).toBe(400);
    } finally {
      await context.close();
    }
  });
});
