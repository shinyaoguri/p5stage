/**
 * 受付の終了と、次の回のための複製 (#272 / ADR 0043 の決定 8)。
 *
 * 確かめる約束:
 *
 * - 主催が受付を閉じると、メンバーは作品を出すことも取り下げることもできない。
 *   出された作品とページはそのまま読める。開け直すと元に戻る
 * - 受付の欄は主催にだけ出る。メンバーが API に直に送っても 404
 * - 複製すると、コレクションの形 (準備中・締切も) と設定をコピーした新しいスタジオができ、
 *   主催のピック (#1430) も写す。メンバーの作品とメンバーは持ち越さない。複製した人が主催になり、受付は開いた状態で始まる
 */

import { expect, test } from "@playwright/test";

import { FAKE_SECOND_VIEWER } from "./fake-github/viewer";
import {
  addCollection,
  addOwn,
  callApi,
  collection,
  createStudioAsHost,
  entry,
  folder,
  formsReady,
  gotoCollection,
  gotoStudio,
  inviteUrl,
  joinAsMember,
  memberContext,
  openSettings,
  saveMemberSketch,
} from "./studio-helpers";
import { answerConfirm, openEditor, saveNewSketch } from "./helpers";

test.describe("受付の終了", () => {
  test("閉じると出す・取り下げるができず、開け直すと戻る", async ({
    page,
    browser,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E 受付の終了 ${Date.now()}`,
    });
    await addCollection(page, { title: "お題" });
    const invite = await inviteUrl(page);

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await joinAsMember(member, id, invite);
      const sketch = {
        id: await saveMemberSketch(member, id, "閉じる前の作品"),
        title: "閉じる前の作品",
      };
      await addOwn(member, "お題", sketch);
      await expect(member.locator("[data-withdraw]")).toHaveCount(1);
      // 受付の欄 (設定) は主催にだけ。メンバーが設定を開いても 404。
      await expect(member.locator("#studio-reception")).toHaveCount(0);
      expect((await member.goto(`/studios/${id}/settings`))?.status()).toBe(
        404
      );
      await member.goto(`/studios/${id}`);

      // 主催が設定で閉じる。確かめに、止まることと戻せることを言う。
      await openSettings(page, id);
      const reception = page.locator("#studio-reception");
      await reception.getByRole("button", { name: "受付を閉じる" }).click();
      const message = await answerConfirm(page, "受付を閉じる");
      await expect(
        reception.getByRole("button", { name: "受付を開け直す" })
      ).toBeVisible();
      expect(message).toContain("受付を閉じます");
      expect(message).toContain("いつでも開け直せます");

      // メンバーの側: 作品は読めるが、出す欄も取り下げも無い。
      await member.reload();
      await expect(member.locator(".studio-archived")).toBeVisible();
      await gotoCollection(member, "お題");
      // コレクションのページにも、出す口が無い理由を出す (#917)。
      await expect(
        collection(member, "お題").locator("[data-studio-archived]")
      ).toBeVisible();
      await expect(entry(member, "お題", sketch.title)).toBeVisible();
      await expect(
        collection(member, "お題").locator("[data-open-entry]")
      ).toHaveCount(0);
      await expect(member.locator("[data-withdraw]")).toHaveCount(0);
      // メンバーは受付を開け直せない (存在も漏らさない 404)。
      expect(
        await callApi(member, "PATCH", `/api/studios/${id}`, {
          archived: false,
        })
      ).toBe(404);

      // 開け直すのは確かめずに通る。メンバーはまた出せる。
      await formsReady(page);
      await reception.getByRole("button", { name: "受付を開け直す" }).click();
      await expect(
        reception.getByRole("button", { name: "受付を閉じる" })
      ).toBeVisible();
      await gotoStudio(member);
      await expect(member.locator(".studio-archived")).toHaveCount(0);
      await gotoCollection(member, "お題");
      await expect(
        collection(member, "お題").locator("[data-studio-archived]")
      ).toHaveCount(0);
      await expect(
        collection(member, "お題").locator("[data-open-entry]")
      ).toHaveCount(1);
      await expect(member.locator("[data-withdraw]")).toHaveCount(1);

      // 真偽値でない指定は断る (文字列の "false" で閉じてしまわないように)。
      expect(
        await callApi(page, "PATCH", `/api/studios/${id}`, {
          archived: "false",
        })
      ).toBe(400);
    } finally {
      await context.close();
    }
  });
});

test.describe("次の回のための複製", () => {
  test("コレクションと設定・主催のピックをコピーし、メンバーとその作品は持ち越さない", async ({
    page,
    browser,
  }) => {
    test.slow();
    const sourceTitle = `E2E 複製の元 ${Date.now()}`;
    const id = await createStudioAsHost(page, {
      title: sourceTitle,
      description: "前期",
    });
    await openEditor(page);
    const lesson = await saveNewSketch(page, "教材", "unlisted");
    await gotoStudio(page, id);
    await addCollection(page, {
      title: "第 1 回",
      description: "circle() を使う",
      deadline: "2099-04-17T23:59",
    });
    await addCollection(page, { title: "第 2 回 (準備中)", draft: true });
    await gotoCollection(page, "第 1 回");
    const cid = await collection(page, "第 1 回").getAttribute(
      "data-collection-id"
    );
    expect(
      await callApi(
        page,
        "POST",
        `/api/studios/${id}/collections/${cid ?? ""}/entries`,
        { sketch: lesson, hideCode: true }
      )
    ).toBe(200);
    await gotoCollection(page, "第 1 回");
    const sourceDeadline = await collection(page, "第 1 回")
      .locator("[data-deadline-line] time")
      .getAttribute("datetime");
    const invite = await inviteUrl(page);

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await joinAsMember(member, id, invite);
      const sketch = {
        id: await saveMemberSketch(member, id, "元の回の作品"),
        title: "元の回の作品",
      };
      await addOwn(member, "第 1 回", sketch);
      // メンバーには複製の欄 (設定) が無く、API に直に送っても 404。
      await expect(member.locator("#studio-duplicate")).toHaveCount(0);
      expect(
        await callApi(member, "POST", `/api/studios/${id}/duplicate`, {
          title: "乗っ取り",
        })
      ).toBe(404);
    } finally {
      await context.close();
    }

    // 主催が設定で複製する。作ってすぐなので締切はずらさないと示す。
    await openSettings(page, id);
    const panel = page.locator("#studio-duplicate");
    await expect(panel.locator("[data-deadline-shift]")).toContainText(
      "締切と受付の開始はそのまま引き継ぎます"
    );
    await expect(panel.getByLabel("タイトル")).toHaveValue(sourceTitle);
    await panel.getByLabel("タイトル").fill(`${sourceTitle} (後期)`);
    await panel.getByLabel("説明 (任意)").fill("後期");
    await panel.getByRole("button", { name: "複製して作る" }).click();

    await expect(page).not.toHaveURL(new RegExp(`/studios/${id}$`));
    await expect(page).toHaveURL(/\/studios\/[A-Za-z0-9_-]{16}$/);
    await expect(page.locator("#studio-title")).toHaveText(
      `${sourceTitle} (後期)`
    );
    await expect(page.locator("#studio-role")).toHaveText("あなたは主催です");
    await expect(page.locator(".studio-archived")).toHaveCount(0);

    // メンバーは持ち越さない。
    await expect(page.locator("#studio-members")).not.toContainText(
      FAKE_SECOND_VIEWER.login
    );
    await expect(page.locator("#studio-members .count")).toHaveText("0");

    // コレクションの形とピックは写り、メンバーの作品は持ち越さない。準備中は準備中のまま。
    await expect(
      folder(page, "第 1 回").locator("[data-folder-count]")
    ).toHaveText("1 作品");
    await expect(
      folder(page, "第 2 回 (準備中)").locator("[data-draft-mark]")
    ).toBeVisible();
    await gotoCollection(page, "第 1 回");
    const first = collection(page, "第 1 回");
    await expect(first).toContainText("circle() を使う");
    await expect(first.locator("[data-deadline-line] time")).toHaveAttribute(
      "datetime",
      sourceDeadline ?? ""
    );
    await expect(entry(page, "第 1 回", "元の回の作品")).toHaveCount(0);
    await expect(entry(page, "第 1 回", "教材")).toContainText(
      "コードは伏せてあります"
    );
  });
});
