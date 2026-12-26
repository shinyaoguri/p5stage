/**
 * 主催がメンバーの作品の Gist をまとめてクローンする (#446 / ADR 0087)。
 *
 * Gist の場所は閲覧者に渡さない (ADR 0065)。その例外なので、セキュリティの境界を縛る。
 *
 * - 設定がオフのスタジオでは、主催にも Gist の ID・URL が出ない (取得の API は 409、
 *   設定ページの HTML にも出ない)
 * - オンのスタジオでも、取得できるのは主催だけ。メンバー (出した本人も)・非所属者は 404、
 *   未ログインは 401
 * - スクリプトに入るのは、オンの間にメンバーが出した作品の Gist だけ
 * - オンの間は、参加の画面と作品を出す欄 (スタジオページ・エディタのダイアログ) で告知する
 */

import { expect, test, type Page } from "@playwright/test";

import {
  answerConfirm,
  login,
  openEditor,
  openShareMenu,
  setProjectName,
  toasts,
  typeIntoEditor,
} from "./helpers";
import {
  addCollection,
  addOwn,
  callApi,
  collection,
  createStudioAsHost,
  formsReady,
  freshLogin,
  gotoCollection,
  inviteUrl,
  memberContext,
  chooseSketch,
  openEntryPanel,
  openSettings,
  saveMemberSketch,
} from "./studio-helpers";

/** 作者として作品の Gist ID を引く (作者にだけ返る — ADR 0065)。 */
async function ownGistId(page: Page, sketchId: string): Promise<string> {
  return page.evaluate(async (id) => {
    const response = await fetch(`/api/sketches/${id}`);
    const body = (await response.json()) as { sketch: { gistId: string } };
    return body.sketch.gistId;
  }, sketchId);
}

/** 取得の API を叩く。状態と本文・ヘッダーを返す。 */
async function fetchScript(
  page: Page,
  studioId: string
): Promise<{
  status: number;
  body: string;
  type: string | null;
  disposition: string | null;
  cache: string | null;
}> {
  return page.evaluate(async (id) => {
    const response = await fetch(`/api/studios/${id}/gist-clone`);
    return {
      status: response.status,
      body: await response.text(),
      type: response.headers.get("Content-Type"),
      disposition: response.headers.get("Content-Disposition"),
      cache: response.headers.get("Cache-Control"),
    };
  }, studioId);
}

test.describe("Gist のまとめての取得", () => {
  test("オフの間は主催にも渡さず、オンの間に出された作品だけを主催にだけ渡す", async ({
    page,
    browser,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E Gist の取得 ${Date.now()}`,
    });
    await addCollection(page, { title: "課題" });
    const invite = await inviteUrl(page);

    const memberLogin = freshLogin();
    const memberContextA = await memberContext(browser, memberLogin);
    const outsiderContext = await memberContext(browser, freshLogin());
    const anonymousContext = await browser.newContext();
    try {
      // --- 設定がオフ: 告知は出ず、オンにする前に出された作品は対象にならない ----------
      const member = await memberContextA.newPage();
      await openEditor(member);
      await login(member);
      await member.goto(invite);
      await expect(member.locator("[data-gist-clone-notice]")).toHaveCount(0);
      await member.getByRole("button", { name: "参加する" }).click();
      await expect(member).toHaveURL(`/studios/${id}`);

      const before = {
        id: await saveMemberSketch(member, id, "オンにする前の作品"),
        title: "オンにする前の作品",
      };
      await gotoCollection(member, "課題");
      await formsReady(member);
      await expect(
        collection(member, "課題").locator("[data-gist-clone-notice]")
      ).toHaveCount(0);
      await addOwn(member, "課題", before);
      const beforeGist = await ownGistId(member, before.id);
      expect(beforeGist).toMatch(/^[0-9a-f]{16,64}$/);

      // 主催にも、設定がオフの間は Gist の場所を渡さない。
      await openSettings(page, id);
      const section = page.locator("#studio-gist-clone");
      await expect(section.locator("[data-gist-clone-count]")).toContainText(
        "今は許していません"
      );
      await expect(section.locator("[data-gist-clone-download]")).toHaveCount(
        0
      );
      const off = await fetchScript(page, id);
      expect(off.status).toBe(409);
      expect(off.body).not.toContain(beforeGist);
      expect(off.body).not.toContain("gist.github.com");
      const settingsHtml = await page.content();
      expect(settingsHtml).not.toContain(beforeGist);
      expect(settingsHtml).not.toContain("gist.github.com");

      // --- 主催がオンにする (確かめてから) --------------------------------------
      const reloaded = page.waitForEvent("load");
      await section.getByRole("button", { name: "取得を許す" }).click();
      const question = await answerConfirm(page, "取得を許す");
      expect(question).toContain("許していない間に出された作品は");
      await reloaded;
      await formsReady(page);
      await expect(section.locator("[data-gist-clone-count]")).toContainText(
        "今の対象は 0 件です。許していない間に出された 1 件は含みません。"
      );
      // 設定ページの HTML には、オンでも Gist の場所を書かない (スクリプトは API からだけ)。
      expect(await page.content()).not.toContain(beforeGist);

      // オフの間に開いた画面 (告知が出ていない) からは出せず、読み込み直すよう言われる。
      const stalePanel = await openEntryPanel(collection(member, "課題"));
      await expect(stalePanel.locator("[data-gist-clone-notice]")).toHaveCount(
        0
      );
      await chooseSketch(stalePanel, before.id);
      // 出している作品なので「出し直す」(#397)。
      await stalePanel.locator("#studio-entry-confirm").click();
      await expect(stalePanel.locator("#studio-entry-error")).toContainText(
        "ページを読み込み直して"
      );
      await stalePanel.getByRole("button", { name: "やめる" }).click();

      // --- オンの間: 参加の画面と出す欄で告知する ----------------------------------
      const outsider = await outsiderContext.newPage();
      await openEditor(outsider);
      await login(outsider);
      await outsider.goto(invite);
      await expect(outsider.locator("#join-gist-clone")).toContainText(
        "Gist (保存した全部の版) を、主催はまとめて取得できます"
      );

      await gotoCollection(member, "課題", id);
      const panelOn = await openEntryPanel(collection(member, "課題"));
      await expect(panelOn.locator("[data-gist-clone-notice]")).toContainText(
        "主催がまとめて取得できるようになります"
      );

      // エディタの「スタジオへ出す」でも告知し、そこから出す。
      await openEditor(member);
      await typeIntoEditor(
        member,
        "function setup(){ createCanvas(80,80); background(30); noLoop(); }"
      );
      await setProjectName(member, "オンの後の作品");
      await openShareMenu(member);
      await member.locator("#studio-submit").click();
      const dialog = member.locator("#studio-submit-dialog");
      await expect(dialog).toBeVisible();
      await expect(dialog.locator("[data-gist-clone-note]")).toContainText(
        "主催がまとめて取得できるようになります"
      );
      await dialog.locator("#studio-submit-confirm").click();
      await expect(
        toasts(member, "success").filter({ hasText: "「課題」に出しました" })
      ).toBeVisible();
      const afterId = new URL(member.url()).searchParams.get("sketch") ?? "";
      const afterGist = await ownGistId(member, afterId);
      expect(afterGist).toMatch(/^[0-9a-f]{16,64}$/);

      // --- 主催だけがスクリプトを取れ、オンの間に出された作品だけが入る ----------------
      const script = await fetchScript(page, id);
      expect(script.status).toBe(200);
      expect(script.type).toContain("text/x-shellscript");
      expect(script.disposition).toMatch(
        new RegExp(`^attachment; filename="p5stage-studio-${id}-clone\\.sh"$`)
      );
      expect(script.cache).toBe("private, no-store");
      expect(script.body.startsWith("#!/bin/sh\n")).toBe(true);
      expect(script.body).toContain(
        `clone 'https://gist.github.com/${afterGist}.git' 'p5stage-studio-${id}/01-課題/${memberLogin}'`
      );
      expect(script.body).not.toContain(beforeGist);

      // 設定ページのボタンからも取れる (ファイルとして落ちる)。
      await page.reload();
      await formsReady(page);
      await expect(section.locator("[data-gist-clone-count]")).toContainText(
        "今の対象は 1 件です。"
      );
      const downloaded = page.waitForEvent("download");
      await section.locator("[data-gist-clone-download]").click();
      const download = await downloaded;
      expect(download.suggestedFilename()).toBe(
        `p5stage-studio-${id}-clone.sh`
      );

      // メンバー (出した本人も)・非所属者は 404、未ログインは 401。
      expect(
        await callApi(member, "GET", `/api/studios/${id}/gist-clone`)
      ).toBe(404);
      expect(
        await callApi(outsider, "GET", `/api/studios/${id}/gist-clone`)
      ).toBe(404);
      const anonymous = await anonymousContext.newPage();
      await anonymous.goto("/");
      expect(
        await callApi(anonymous, "GET", `/api/studios/${id}/gist-clone`)
      ).toBe(401);

      // メンバーは設定を変えられない (主催でなければ「無い」と同じ)。
      expect(
        await callApi(member, "PATCH", `/api/studios/${id}`, {
          gistClone: false,
        })
      ).toBe(404);

      // --- オフに戻すと、主催にもまた渡さない -----------------------------------
      const reloadedOff = page.waitForEvent("load");
      await section.getByRole("button", { name: "取得を止める" }).click();
      await reloadedOff;
      const offAgain = await fetchScript(page, id);
      expect(offAgain.status).toBe(409);
      expect(offAgain.body).not.toContain(afterGist);
    } finally {
      await memberContextA.close();
      await outsiderContext.close();
      await anonymousContext.close();
    }
  });
});
