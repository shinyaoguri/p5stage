/**
 * コレクションのページとフォルダの一覧 (#762 / #917・ADR 0140)。
 *
 * 確かめる約束:
 *
 * - スタジオのページはコレクションをフォルダとして 1 行ずつ並べる。行には題・受付の札・件数・
 *   縮小画 (最大 4 枚と残りの +N)・作業中の人数を出し、押すとコレクションのページへ移る。
 *   コレクションのページのパンくずからスタジオのページへ戻れる
 * - 作業中の人数は所属者にだけ出す (外に開いたスタジオの非所属者には出さない)
 * - コレクションを足すと、できたコレクションのページへ移る。「…」メニューから消すと
 *   スタジオのページへ戻り、フォルダも消える
 * - 準備中のコレクションの URL は、メンバーには 404 (主催には開ける)
 * - コレクションのページの格子には、所属者の作業中の作品が出された作品と混ざって並ぶ。
 *   出された作品が作業中なら 1 枚にまとめ「作業中」の札を付ける。まだ出していない作業中の
 *   作品 (雛形からの派生) は先頭に「まだ出していません」を添えて並ぶ
 * - 自動で立ったスタジオのライブ (作業中を見せ合う — ADR 0131) は、見せ合うコレクションでだけ
 *   作業中に数える。同じ作品を出した見せ合わないコレクションには出さない
 * - 絞り込みのチップ (すべて / 作業中 / 出された作品) で格子のタイルを見せ分ける
 *
 * 線引きの細部 (`pickStudioLive`・`collectionTiles`・`receivingChip`) は単体テスト
 * (`apps/web/test/studio-collection-page.test.ts` ほか) が固定している。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  answerConfirm,
  openEditor,
  saveAgain,
  saveNewSketch,
  typeIntoEditor,
} from "./helpers";
import {
  addCollection,
  addOwn,
  callApi,
  collection,
  collectionMenu,
  createStudioAsHost,
  entry,
  folder,
  formsReady,
  gotoCollection,
  gotoStudio,
  inviteUrl,
  joinAsMember,
  memberContext,
  setAccess,
} from "./studio-helpers";

const FUTURE_DEADLINE = "2099-12-31T23:59";

/** コレクションのページの URL (`/studios/:id/collections/:cid`)。 */
function collectionUrlPattern(studioId: string): RegExp {
  return new RegExp(`/studios/${studioId}/collections/[A-Za-z0-9_-]{16}$`);
}

/** 描いて保存した作品 (雛形のままの作品はライブの一覧に載らない — ADR 0084)。 */
async function saveDrawnSketch(
  page: Page,
  title: string,
  visibility: "public" | "unlisted" = "public"
): Promise<string> {
  await openEditor(page);
  await typeIntoEditor(
    page,
    "function setup(){ createCanvas(80,80); background(30); noLoop(); }"
  );
  return saveNewSketch(page, title, visibility);
}

test.describe("フォルダの一覧とコレクションのページ", () => {
  test("足すとコレクションのページへ移り、フォルダの行から開け、パンくずで戻り、消すとスタジオのページへ戻る", async ({
    page,
  }) => {
    const id = await createStudioAsHost(page, {
      title: `E2E フォルダ ${Date.now()}`,
    });
    await expect(page.locator("#studio-collections")).toContainText(
      "コレクションはまだありません"
    );

    // 足すと、できたコレクションのページへ移る。
    await addCollection(page, { title: "第 1 回", deadline: FUTURE_DEADLINE });
    await expect(page).toHaveURL(collectionUrlPattern(id));
    await expect(page.locator("#collection-title")).toHaveText("第 1 回");
    const collectionUrl = new URL(page.url()).pathname;

    // パンくずからスタジオのページへ戻る。
    await page.locator("#collection-studio-link").click();
    await expect(page).toHaveURL(`/studios/${id}`);

    // フォルダの 1 行。題・受付の札・締切・件数。まだ作品が無ければ縮小画は無い。
    const row = folder(page, "第 1 回");
    await expect(row.locator("[data-deadline-chip]")).toHaveText("受付中");
    await expect(row.locator("[data-folder-when]")).toContainText("締切");
    await expect(row.locator("[data-folder-count]")).toHaveText("0 作品");
    await expect(row.locator(".folder-thumb")).toHaveCount(0);
    await expect(row.locator("[data-folder-more]")).toHaveCount(0);
    // スタジオのページには中身 (作品・操作) を描かない。
    await expect(page.locator("[data-collection]")).toHaveCount(0);
    await expect(page.locator("[data-open-entry]")).toHaveCount(0);

    // 行を押すとコレクションのページへ移る。
    await row.getByRole("link").click();
    await expect(page).toHaveURL(collectionUrl);
    await expect(collection(page, "第 1 回")).toBeVisible();

    // 「…」メニューから消すと、スタジオのページへ戻り、フォルダも消える。
    await collectionMenu(collection(page, "第 1 回"), "削除");
    await answerConfirm(page, "削除する");
    await expect(page).toHaveURL(`/studios/${id}`);
    await expect(page.locator("[data-collection-folder]")).toHaveCount(0);
    await expect(page.locator("#studio-collections")).toContainText(
      "コレクションはまだありません"
    );
    expect((await page.goto(collectionUrl))?.status()).toBe(404);
  });

  test("主催は「…」から作品を並べ替え、元の並びにも戻せる (#1417)", async ({
    page,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E 並べ替え ${Date.now()}`,
    });
    const ids: string[] = [];
    for (const title of ["格子", "波", "はじめに"]) {
      ids.push(await saveDrawnSketch(page, title));
    }
    await gotoStudio(page, id);
    await addCollection(page, { title: "教材" });
    const cid = await collection(page, "教材").getAttribute(
      "data-collection-id"
    );
    for (const sketch of ids) {
      expect(
        await callApi(
          page,
          "POST",
          `/api/studios/${id}/collections/${cid}/entries`,
          { sketch }
        )
      ).toBe(200);
    }
    await gotoCollection(page, "教材");
    const tiles = page.locator("[data-entries] [data-tile]");
    const shown = (): Promise<(string | null)[]> =>
      tiles.evaluateAll((all) => all.map((tile) => tile.dataset.tile ?? null));
    expect(await shown()).toEqual(ids);

    const dialog = page.locator("dialog[data-entry-order]");
    const rows = dialog.locator("[data-order-item]");
    await collectionMenu(collection(page, "教材"), "作品を並べ替える");
    await expect(dialog).toBeVisible();
    // 並べ替えていないうちは、戻す並びが無い。
    await expect(
      dialog.getByRole("button", { name: "元の並びに戻す" })
    ).toHaveCount(0);

    // 保存せずに閉じると、動かした並びは残らない。
    const up = dialog.getByRole("button", { name: "「はじめに」を上へ" });
    await up.click();
    await expect(rows).toHaveText([/格子/, /はじめに/, /波/]);
    await dialog.getByRole("button", { name: "やめる" }).click();
    await collectionMenu(collection(page, "教材"), "作品を並べ替える");
    await expect(rows).toHaveText([/格子/, /波/, /はじめに/]);

    // キーボードだけで先頭まで動かして保存する (フォーカスは押したボタンに残る)。
    await up.focus();
    await page.keyboard.press("Enter");
    await expect(up).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(rows).toHaveText([/はじめに/, /格子/, /波/]);
    const saved = page.waitForEvent("load");
    await dialog.getByRole("button", { name: "並びを保存" }).click();
    await saved;
    expect(await shown()).toEqual([ids[2], ids[0], ids[1]]);

    await collectionMenu(collection(page, "教材"), "作品を並べ替える");
    const reset = page.waitForEvent("load");
    await dialog.getByRole("button", { name: "元の並びに戻す" }).click();
    await reset;
    expect(await shown()).toEqual(ids);
  });

  test("準備中のコレクションの URL はメンバーには 404 で、主催には開ける", async ({
    page,
    browser,
  }) => {
    const id = await createStudioAsHost(page, {
      title: `E2E 準備中の URL ${Date.now()}`,
    });
    await addCollection(page, { title: "来週のお題", draft: true });
    const draftUrl = new URL(page.url()).pathname;
    await expect(
      collection(page, "来週のお題").locator("[data-draft-mark]")
    ).toBeVisible();
    const invite = await inviteUrl(page);
    // 主催のフォルダの行には「準備中」の札が付く。
    await expect(
      folder(page, "来週のお題").locator("[data-draft-mark]")
    ).toHaveText("準備中");

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await joinAsMember(member, id, invite);
      await expect(member.locator("[data-collection-folder]")).toHaveCount(0);
      const response = await member.goto(draftUrl);
      expect(response?.status()).toBe(404);
      expect(response?.headers()["cache-control"]).toBe("private, no-store");
    } finally {
      await context.close();
    }

    const response = await page.goto(draftUrl);
    expect(response?.status()).toBe(200);
    await expect(page.locator("#collection-title")).toHaveText("来週のお題");
  });

  test("縮小画は 4 枚までで残りを +N で示し、作業中の人数は所属者にだけ出す", async ({
    page,
    browser,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E フォルダの縮小画 ${Date.now()}`,
    });
    // 主催の作品を 5 つ作り、ピックとして置く (縮小画の上限 4 を超える)。
    const picks: string[] = [];
    for (let index = 1; index <= 5; index++) {
      await openEditor(page);
      picks.push(await saveNewSketch(page, `主催の見本 ${index}`, "public"));
    }
    await gotoStudio(page, id);
    await addCollection(page, { title: "見せ合う回", shareWork: true });
    const cid =
      (await collection(page, "見せ合う回").getAttribute(
        "data-collection-id"
      )) ?? "";
    for (const sketch of picks) {
      expect(
        await callApi(
          page,
          "POST",
          `/api/studios/${id}/collections/${cid}/entries`,
          { sketch }
        )
      ).toBe(200);
    }
    const invite = await inviteUrl(page);

    const context = await memberContext(browser);
    const outsiderContext = await browser.newContext();
    try {
      const member = await context.newPage();
      await joinAsMember(member, id, invite);
      const title = "見せ合う作品";
      const sketchId = await saveDrawnSketch(member, title);
      await gotoStudio(member, id);
      await addOwn(member, "見せ合う回", { id: sketchId, title });

      // 見せ合うコレクションに出した作品は、エディタで開いているだけで作業中になる。
      const editor = await context.newPage();
      await editor.goto(`/edit?sketch=${sketchId}`);
      await expect(editor.locator("#editor-root")).toHaveAttribute(
        "data-broadcast",
        "connected"
      );

      // 主催のフォルダの行: 6 作品、縮小画 4 枚と +2、1 人が作業中。
      const row = folder(page, "見せ合う回");
      await expect
        .poll(async () => {
          await gotoStudio(page);
          return row.locator("[data-folder-working]").count();
        })
        .toBe(1);
      await expect(row.locator("[data-folder-working]")).toHaveText(
        "1 人が作業中"
      );
      await expect(row.locator("[data-folder-count]")).toHaveText("6 作品");
      await expect(row.locator(".folder-thumb")).toHaveCount(4);
      await expect(row.locator("[data-folder-more]")).toHaveText("+2");

      // 外に開いたスタジオの非所属者には、件数と縮小画は見えても作業中の人数は出さない。
      await setAccess(page, "unlisted", "invite");
      const outsider = await outsiderContext.newPage();
      await outsider.goto(`/studios/${id}`);
      const outsideRow = folder(outsider, "見せ合う回");
      await expect(outsideRow.locator("[data-folder-count]")).toHaveText(
        "6 作品"
      );
      await expect(outsideRow.locator("[data-folder-more]")).toHaveText("+2");
      await expect(outsideRow.locator("[data-folder-working]")).toHaveCount(0);
      // コレクションのページにも、非所属者には作業中のタイルを出さない。
      await gotoCollection(outsider, "見せ合う回");
      await expect(entry(outsider, "見せ合う回", title)).toBeVisible();
      await expect(
        collection(outsider, "見せ合う回").locator("[data-working]")
      ).toHaveCount(0);
      await expect(outsider.locator("[data-tile-filter]")).toHaveCount(0);
    } finally {
      await context.close();
      await outsiderContext.close();
    }
  });

  test("作業中の作品を出された作品と混ぜて並べ、自動のライブは見せ合うコレクションでだけ数え、チップで見せ分ける", async ({
    page,
    browser,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E 作業中のタイル ${Date.now()}`,
    });
    // 雛形と、主催のピックにする作品。
    const templateId = await saveDrawnSketch(page, "円の雛形");
    await openEditor(page);
    const pickId = await saveNewSketch(page, "主催の見本", "public");
    await gotoStudio(page, id);
    await addCollection(page, {
      title: "見せ合う回",
      shareWork: true,
      template: templateId,
    });
    const cid =
      (await collection(page, "見せ合う回").getAttribute(
        "data-collection-id"
      )) ?? "";
    expect(
      await callApi(
        page,
        "POST",
        `/api/studios/${id}/collections/${cid}/entries`,
        { sketch: pickId }
      )
    ).toBe(200);
    await addCollection(page, { title: "ふつうの回" });
    const invite = await inviteUrl(page);

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await joinAsMember(member, id, invite);
      // 同じ作品を、見せ合う回とふつうの回の両方に出す。
      const title = "両方に出した作品";
      const sketchId = await saveDrawnSketch(member, title);
      await gotoStudio(member, id);
      await addOwn(member, "見せ合う回", { id: sketchId, title });
      await addOwn(member, "ふつうの回", { id: sketchId, title });

      // 雛形から始めた派生 (まだ出していない)。描き直して保存すると作業中に並ぶ。
      await gotoCollection(member, "見せ合う回");
      await formsReady(member);
      await collection(member, "見せ合う回")
        .locator("[data-start-template]")
        .click();
      await member.locator("#fork-confirm").click();
      await member.waitForURL(/\/edit\?sketch=/);
      const forkId = new URL(member.url()).searchParams.get("sketch") ?? "";
      await typeIntoEditor(
        member,
        "function setup(){ createCanvas(80,80); background(200); noLoop(); }"
      );
      await saveAgain(member);
      await expect(member.locator("#editor-root")).toHaveAttribute(
        "data-broadcast",
        "connected"
      );

      // 出した作品もエディタで開く (見せ合うコレクションの設定で自動でスタジオに見せる)。
      const editor = await context.newPage();
      await editor.goto(`/edit?sketch=${sketchId}`);
      await expect(editor.locator("#editor-root")).toHaveAttribute(
        "data-broadcast",
        "connected"
      );

      // 主催が見る見せ合う回: 作業中は 2 枚 (出した作品と、まだ出していない派生)。
      const sharing = collection(page, "見せ合う回");
      await expect
        .poll(async () => {
          await gotoCollection(page, "見せ合う回");
          return sharing.locator("[data-entries] li[data-working]").count();
        })
        .toBe(2);
      const tiles = sharing.locator("[data-entries] .grid > li");
      await expect(tiles).toHaveCount(3);
      // 出していない作業中の作品が先頭。出していないことを添える。
      const fork = tiles.first();
      await expect(fork.locator("a.card")).toHaveAttribute(
        "href",
        new RegExp(`/${forkId}$`)
      );
      await expect(fork.locator("[data-working-mark]")).toHaveText("作業中");
      await expect(fork.locator("[data-not-submitted]")).toHaveText(
        "まだ出していません"
      );
      // 出した作品が作業中なら 1 枚にまとめる (作業中の札と、出した行の付け足しの両方)。
      const submitted = entry(page, "見せ合う回", title);
      await expect(submitted).toHaveCount(1);
      await expect(submitted).toHaveAttribute("data-working", "");
      await expect(submitted.locator("[data-working-mark]")).toHaveText(
        "作業中"
      );
      await expect(submitted.locator("[data-entry]")).toBeVisible();
      // 作業中でないピックには札が付かない。
      const pick = entry(page, "見せ合う回", "主催の見本");
      await expect(pick).not.toHaveAttribute("data-working", "");
      await expect(pick.locator("[data-working-mark]")).toHaveCount(0);

      // 絞り込みのチップ。作業中だけ・出された作品だけ・すべてを切り替える。
      const filter = page.locator("[data-tile-filter]");
      await expect(filter).toBeVisible();
      const option = (value: string) =>
        filter.locator(`[data-tile-filter-option='${value}']`);
      await expect(option("all")).toHaveAttribute("aria-pressed", "true");
      await option("working").click();
      await expect(option("working")).toHaveAttribute("aria-pressed", "true");
      await expect(option("all")).toHaveAttribute("aria-pressed", "false");
      await expect(fork).toBeVisible();
      await expect(submitted).toBeVisible();
      await expect(pick).toBeHidden();
      await option("entries").click();
      await expect(fork).toBeHidden();
      await expect(submitted).toBeVisible();
      await expect(pick).toBeVisible();
      await option("all").click();
      await expect(tiles.filter({ visible: true })).toHaveCount(3);

      // ふつうの回では、自動で立ったスタジオのライブを作業中に数えない。
      await gotoCollection(page, "ふつうの回");
      const plain = collection(page, "ふつうの回");
      await expect(entry(page, "ふつうの回", title)).toBeVisible();
      await expect(plain.locator("[data-working]")).toHaveCount(0);
      await expect(plain.locator("[data-working-mark]")).toHaveCount(0);
      await expect(page.locator("[data-tile-filter]")).toHaveCount(0);

      // フォルダの行も同じ線で数える (同じ人の 2 作品は 1 人)。
      await gotoStudio(page);
      await expect(
        folder(page, "見せ合う回").locator("[data-folder-working]")
      ).toHaveText("1 人が作業中");
      await expect(
        folder(page, "ふつうの回").locator("[data-folder-working]")
      ).toHaveCount(0);

      // メンバーにも作業中のタイルが見える (派生を開いたエディタは残したまま、別のタブで見る)。
      const viewer = await context.newPage();
      await gotoCollection(viewer, "見せ合う回", id);
      await expect(
        collection(viewer, "見せ合う回").locator(
          "[data-entries] li[data-working]"
        )
      ).toHaveCount(2);
    } finally {
      await context.close();
    }
  });
});
