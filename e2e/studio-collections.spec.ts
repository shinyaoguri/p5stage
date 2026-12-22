/**
 * スタジオ (#207 / #282、ADR 0035・0043) — コレクションと作品を出すこと・締切。
 *
 * 確かめる約束:
 *
 * - **準備中のコレクションはメンバーに見えない** (画面にも、作品を出す口にも)
 * - メンバーは自分の作品を出す・出し直す・取り下げることができ、出した時点の版が残る
 * - **締切後の印は保存せず、出した時刻と締切から求める** — 締切を後から動かすと印が
 *   付け直される (ADR 0035 の決定 4・ADR 0043 の決定 5)
 * - **締切で受付を止めたコレクション**は締切の後にメンバーが出す・取り下げるのを断り、
 *   **受付の開始の前**は出させない。主催は外せる (#530 / ADR 0089)
 * - **1 人が出せる作品の数の上限**に達したメンバーは新しい作品を出せず、取り下げれば出せる。
 *   出し直しと主催のピックは数えない (#531 / ADR 0091)
 * - **公開作品だけを受け付ける**コレクションには、メンバーは限定公開の作品を出せない
 *   (#532 / ADR 0092)
 * - **受賞などの印**は主催が付け、結果を発表するまで主催にだけ見える。発表すると印の順に
 *   先頭へ並ぶ (#533 / ADR 0093)
 * - 主催は誰の作品でも「主催のピック」として置ける。メンバーは他人の作品を出せず、
 *   コレクションも作れない・書き換えられない (画面に無い口を直に叩いても)
 *
 * 主催とメンバーの役の割り振りと共有の手順 (コレクションを足す・作品を出すなど) は
 * `studio-helpers.ts`。
 */

import { expect, test } from "@playwright/test";

import { FAKE_SECOND_VIEWER } from "./fake-github/viewer";
import {
  answerConfirm,
  openEditor,
  saveAgain,
  saveButton,
  saveNewSketch,
  typeIntoEditor,
} from "./helpers";
import {
  addCollection,
  addOwn,
  callApi,
  collection,
  createStudioAsHost,
  entry,
  folder,
  gotoCollection,
  gotoStudio,
  inviteUrl,
  joinAsMember,
  memberContext,
  chooseSketch,
  collectionMenu,
  openCollectionCreate,
  openCollectionEdit,
  openEntryPanel,
  openSettings,
  saveMemberSketch,
} from "./studio-helpers";

/** 過ぎた締切と、まだ先の締切 (`datetime-local` の値)。 */
const PAST_DEADLINE = "2020-01-01T00:00";
const FUTURE_DEADLINE = "2099-12-31T23:59";

test.describe("コレクション", () => {
  test("主催は足し・並べ替え・消せる。空のタイトルは理由を出して断る", async ({
    page,
  }) => {
    const id = await createStudioAsHost(page, {
      title: `E2E コレクション ${Date.now()}`,
    });

    await expect(page.locator("#studio-collections")).toContainText(
      "コレクションを足す"
    );

    // タイトルが空なら作らない。
    const panel = await openCollectionCreate(page);
    await panel.getByLabel("タイトル").fill(" ");
    // 空白だけは required を通るので、サーバの断りが出る。
    await panel.getByRole("button", { name: "足す" }).click();
    await expect(panel.locator("[data-form-status]")).toHaveText(
      "タイトルを入れてください"
    );

    await page.reload();
    await addCollection(page, {
      title: "第 1 回",
      description: "円を描く\n3 つ以上",
      deadline: FUTURE_DEADLINE,
    });
    await addCollection(page, { title: "第 2 回" });

    await gotoCollection(page, "第 1 回");
    const first = collection(page, "第 1 回");
    // 説明は Markdown で、改行はそのまま改行になる (ADR 0056)。締切は閲覧者の時刻帯で出す。
    await expect(first.locator(".collection-description")).toHaveText(
      "円を描く\n3 つ以上",
      { useInnerText: true }
    );
    await expect(first.locator("[data-deadline-line] time")).toHaveAttribute(
      "datetime",
      new Date(2099, 11, 31, 23, 59).toISOString()
    );
    await gotoCollection(page, "第 2 回");
    await expect(
      collection(page, "第 2 回").locator("[data-deadline-line]")
    ).toHaveCount(0);

    // 並びは足した順 (スタジオのページのフォルダの一覧 — #917)。並べ替えは設定ページで、入れ替えてから 1 回で保存する (#397)。
    // 端のボタンは押せない。
    await gotoStudio(page);
    const titles = page.locator("[data-folder-title]");
    await expect(titles).toHaveText(["第 1 回", "第 2 回"]);
    await openSettings(page, id);
    const order = page.locator("#studio-order");
    const save = order.getByRole("button", { name: "並びを保存" });
    await expect(save).toBeDisabled();
    await expect(
      order.getByRole("button", { name: "「第 1 回」を上へ" })
    ).toBeDisabled();
    await order.getByRole("button", { name: "「第 1 回」を下へ" }).click();
    await expect(order.locator("[data-order-item]")).toHaveText([
      /第 2 回/,
      /第 1 回/,
    ]);
    // 元の並びに戻せば、保存するものは無い。
    await order.getByRole("button", { name: "「第 1 回」を上へ" }).click();
    await expect(save).toBeDisabled();
    await order.getByRole("button", { name: "「第 1 回」を下へ" }).click();
    // 保存できると設定ページが自分で描き直す。その完了まで待ってから移る (#464)。
    const reloaded = page.waitForEvent("load");
    await save.click();
    await reloaded;
    await expect(order.locator("[data-order-item]")).toHaveText([
      /第 2 回/,
      /第 1 回/,
    ]);
    await page.goto(`/studios/${id}`);
    await expect(titles).toHaveText(["第 2 回", "第 1 回"]);

    // 編集のダイアログ (「…」メニューから) には締切がこのブラウザの時刻帯で埋まっている。
    await gotoCollection(page, "第 1 回");
    const edit = await openCollectionEdit(collection(page, "第 1 回"));
    await expect(edit.getByLabel(/^締切 \(/)).toHaveValue(FUTURE_DEADLINE);
    await edit.getByRole("button", { name: "やめる" }).click();
    await expect(edit).toBeHidden();

    // URL のスタジオと違うスタジオの API からは、自分のコレクションでも触れない。
    const otherId = "NoSuchStudio0000";
    const cid = await collection(page, "第 1 回").getAttribute(
      "data-collection-id"
    );

    // 消すときは、出された作品の記録が消え作品は残ることを確かめさせる。消すとスタジオの
    // ページへ戻る (#917)。
    await gotoCollection(page, "第 2 回");
    await collectionMenu(collection(page, "第 2 回"), "削除");
    expect(await answerConfirm(page, "削除する")).toContain("作品そのものは");
    await expect(titles).toHaveText(["第 1 回"]);
    expect(
      await callApi(
        page,
        "DELETE",
        `/api/studios/${otherId}/collections/${cid}`
      )
    ).toBe(404);
    expect(
      await callApi(page, "DELETE", `/api/studios/${id}/collections/${cid}`)
    ).toBe(200);
  });

  test("準備中のコレクションはメンバーに見えず、出すこともできない", async ({
    page,
    browser,
  }) => {
    const id = await createStudioAsHost(page, {
      title: `E2E 準備中 ${Date.now()}`,
    });
    await addCollection(page, { title: "来週のお題", draft: true });
    await expect(
      collection(page, "来週のお題").locator("[data-draft-mark]")
    ).toBeVisible();
    const cid = await collection(page, "来週のお題").getAttribute(
      "data-collection-id"
    );
    const invite = await inviteUrl(page);

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await joinAsMember(member, id, invite);
      const sketchId = await saveMemberSketch(member, id, "メンバーの作品");

      await expect(member.locator("[data-collection-folder]")).toHaveCount(0);
      await expect(member.locator("#studio-collections")).toContainText(
        "コレクションはまだありません"
      );
      // 画面に無い口を叩いても、メンバーには無いのと同じ。
      expect(
        await callApi(
          member,
          "POST",
          `/api/studios/${id}/collections/${cid}/entries`,
          { sketch: sketchId }
        )
      ).toBe(404);

      // 準備中を外すと見える。
      await gotoCollection(page, "来週のお題");
      const edit = await openCollectionEdit(collection(page, "来週のお題"));
      await edit.getByLabel(/準備中/).uncheck();
      await edit.getByRole("button", { name: "保存" }).click();
      await expect(
        collection(page, "来週のお題").locator("[data-draft-mark]")
      ).toHaveCount(0);

      await gotoCollection(member, "来週のお題");
      await expect(collection(member, "来週のお題")).toContainText(
        "まだ何も出ていません"
      );
    } finally {
      await context.close();
    }
  });
});

test.describe("作品を出すことと締切", () => {
  test("締切を過ぎて出した作品に締切後の印が付き、締切を動かすと付け直される", async ({
    page,
    browser,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E 作品を出す ${Date.now()}`,
    });
    await addCollection(page, { title: "過ぎたお題", deadline: PAST_DEADLINE });
    await addCollection(page, {
      title: "先のお題",
      deadline: FUTURE_DEADLINE,
    });
    const invite = await inviteUrl(page);

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await joinAsMember(member, id, invite);
      const sketchId = await saveMemberSketch(member, id, "円のお題");
      const circle = { id: sketchId, title: "円のお題" };

      // 締切を過ぎていても作品は受ける。印が付く。
      await gotoCollection(member, "過ぎたお題");
      await expect(
        collection(member, "過ぎたお題").locator("[data-deadline-line]")
      ).toContainText("過ぎています");
      await addOwn(member, "過ぎたお題", circle);
      const afterDeadline = entry(member, "過ぎたお題", "円のお題");
      await expect(afterDeadline.locator("[data-after-deadline]")).toHaveText(
        "締切後"
      );

      await addOwn(member, "先のお題", circle);
      const onTime = entry(member, "先のお題", "円のお題");
      await expect(onTime.locator("[data-after-deadline]")).toHaveCount(0);
      await expect(onTime).toContainText(FAKE_SECOND_VIEWER.login);
      // 出したばかりは今の版と同じなので「出した版」は出さない。
      await expect(onTime.locator("[data-added-revision]")).toHaveCount(0);
      // カードの下の日時は出した日時の 1 つだけ (作品の更新日時と並べない — #579)。
      await expect(onTime.locator("time")).toHaveCount(1);
      // 出した本人には「提出済み」、主催には通常の提出として「出した日時」と見せる (#1188)。
      await expect(onTime.locator("[data-entry-when]")).toContainText(
        "提出済み"
      );

      // 限定公開の作品が、主催のコレクションのページにも並ぶ (スタジオの中でだけ見つかる)。
      await gotoCollection(page, "過ぎたお題");
      await expect(
        entry(page, "過ぎたお題", "円のお題").locator("[data-after-deadline]")
      ).toBeVisible();
      await expect(
        entry(page, "過ぎたお題", "円のお題").locator("[data-entry-when]")
      ).toContainText("出した日時");

      // 主催が締切を過去へ動かすと、もう出ている作品にも締切後の印が付く (保存していない)。
      await gotoCollection(page, "先のお題");
      const edit = await openCollectionEdit(collection(page, "先のお題"));
      await edit.getByLabel(/^締切 \(/).fill(PAST_DEADLINE);
      await edit.getByRole("button", { name: "保存" }).click();
      await expect(
        entry(page, "先のお題", "円のお題").locator("[data-after-deadline]")
      ).toBeVisible();
      // 締切を外せば印も外れる。
      const again = await openCollectionEdit(collection(page, "先のお題"));
      await again.getByLabel(/^締切 \(/).fill("");
      await again.getByRole("button", { name: "保存" }).click();
      await expect(
        collection(page, "先のお題").locator("[data-deadline-line]")
      ).toHaveCount(0);
      await expect(
        entry(page, "先のお題", "円のお題").locator("[data-after-deadline]")
      ).toHaveCount(0);

      // メンバーが作品を直して保存すると、出した版は「出した版」として辿れる。
      await member.goto(`/edit?sketch=${sketchId}`);
      await expect(saveButton(member)).toHaveAttribute(
        "data-save-status",
        "saved"
      );
      await typeIntoEditor(
        member,
        "function setup() { createCanvas(100, 100); circle(50, 50, 40); }"
      );
      await saveAgain(member);
      await gotoCollection(member, "先のお題", id);
      const revisionLink = entry(member, "先のお題", "円のお題").locator(
        "[data-added-revision]"
      );
      await expect(revisionLink).toHaveAttribute("href", /\?rev=/);
      // 新しい保存の後も日時は 1 つ。「出した版」は日時と同じ組に並ぶ (#579)。
      const when = entry(member, "先のお題", "円のお題").locator(
        "[data-entry-when]"
      );
      await expect(when.locator("[data-added-revision]")).toHaveText(
        "出した版"
      );
      await expect(
        entry(member, "先のお題", "円のお題").locator("time")
      ).toHaveCount(1);

      // 出すダイアログは、新しい保存があることを言って「出し直す」を出す (#397)。
      const resubmit = await openEntryPanel(collection(member, "先のお題"));
      await expect(
        resubmit.locator(`label:has(input[value='${sketchId}'])`)
      ).toContainText("出した版より新しい保存があります");
      // 作品は値で選ぶ。メンバーは他の spec と共有のアカウントで、並行して走る spec が
      // 保存した作品もこの一覧に並ぶ。最初から選ばれている作品 (まだ出していない最初の
      // 作品) がこの作品とは限らない (#609)。
      await chooseSketch(resubmit, sketchId);
      await expect(resubmit.locator("#studio-entry-confirm")).toHaveText(
        "出し直す"
      );
      await resubmit.getByRole("button", { name: "やめる" }).click();

      // 出し直すと、版が今のものに揃って「出した版」は消える。
      await addOwn(member, "先のお題", circle);
      await expect(revisionLink).toHaveCount(0);

      // 取り下げると一覧から消える (作品は残る)。
      await gotoCollection(member, "過ぎたお題");
      await entry(member, "過ぎたお題", "円のお題")
        .getByRole("button", { name: "取り下げる" })
        .click();
      await answerConfirm(member, "外す");
      await expect(
        collection(member, "過ぎたお題").locator("[data-no-entries]")
      ).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test("主催は誰の作品でもピックとして置ける。メンバーは他人の作品を出せず、コレクションも触れない", async ({
    page,
    browser,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E ピック ${Date.now()}`,
    });
    // 主催の作品を作っておく (ピックとして置くもの)。
    await openEditor(page);
    const hostSketch = await saveNewSketch(page, "主催の見本", "public");
    await page.goto(`/studios/${id}`);
    await addCollection(page, { title: "見本とお題" });
    const cid = await collection(page, "見本とお題").getAttribute(
      "data-collection-id"
    );
    const invite = await inviteUrl(page);

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await joinAsMember(member, id, invite);
      const memberSketch = await saveMemberSketch(member, id, "メンバーの傑作");

      // 主催: 自分の作品を選んで置く。
      await gotoCollection(page, "見本とお題");
      let panel = await openEntryPanel(collection(page, "見本とお題"));
      await chooseSketch(panel, hostSketch);
      await panel.getByRole("button", { name: "置く" }).click();
      await expect(
        entry(page, "見本とお題", "主催の見本").locator("[data-pick-mark]")
      ).toHaveText("主催のピック");

      // 主催: メンバーの作品をページの URL で置く。
      await page.reload();
      panel = await openEntryPanel(collection(page, "見本とお題"));
      await panel
        .getByLabel(/作品ページの URL/)
        .fill(
          new URL(`/@${FAKE_SECOND_VIEWER.login}/${memberSketch}`, page.url())
            .href
        );
      await panel.getByRole("button", { name: "置く" }).click();
      await expect(
        entry(page, "見本とお題", "メンバーの傑作").locator("[data-pick-mark]")
      ).toBeVisible();
      // 別のサイトの URL は断る。
      await page.reload();
      panel = await openEntryPanel(collection(page, "見本とお題"));
      await panel
        .getByLabel(/作品ページの URL/)
        .fill(`https://example.com/@someone/${memberSketch}`);
      await panel.getByRole("button", { name: "置く" }).click();
      await expect(panel.locator("#studio-entry-error")).toHaveText(
        "このサイトの作品の URL を入れてください"
      );

      // メンバー: ピックは見えるが、主催が置いたピックは外せない。
      await gotoCollection(member, "見本とお題");
      const pick = entry(member, "見本とお題", "主催の見本");
      await expect(pick.locator("[data-pick-mark]")).toBeVisible();
      await expect(pick.locator("[data-withdraw]")).toHaveCount(0);
      // ピックの日時は置いた日時の 1 つだけ (#579)。
      await expect(pick.locator("time")).toHaveCount(1);
      await expect(pick.locator("[data-entry-when]")).toContainText(
        "置いた日時"
      );

      // メンバー: ピックとして置かれた自分の作品を、出した作品として置き直すことは
      // できない (記録が化けない)。ダイアログは選ばせず、理由を添える。API も断る。
      panel = await openEntryPanel(collection(member, "見本とお題"));
      const conflicted = panel.locator(
        `input[name='sketch'][value='${memberSketch}']`
      );
      await expect(conflicted).toBeDisabled();
      await expect(
        panel.locator(`label:has(input[value='${memberSketch}'])`)
      ).toContainText("主催のピックとして置かれているので");
      await panel.getByRole("button", { name: "やめる" }).click();
      expect(
        await callApi(
          member,
          "POST",
          `/api/studios/${id}/collections/${cid}/entries`,
          {
            sketch: memberSketch,
          }
        )
      ).toBe(409);

      // メンバー: 画面に無い口を直に叩く。
      const base = `/api/studios/${id}/collections`;
      const statuses = {
        otherSketch: await callApi(member, "POST", `${base}/${cid}/entries`, {
          sketch: hostSketch,
        }),
        create: await callApi(member, "POST", base, { title: "乗っ取り" }),
        edit: await callApi(member, "PATCH", `${base}/${cid}`, {
          title: "乗っ取り",
        }),
        reorder: await callApi(member, "PUT", base, { order: [cid] }),
        remove: await callApi(member, "DELETE", `${base}/${cid}`),
        withdrawPick: await callApi(
          member,
          "DELETE",
          `${base}/${cid}/entries/${hostSketch}`
        ),
      };
      expect(statuses).toEqual({
        otherSketch: 403,
        create: 404,
        edit: 404,
        reorder: 404,
        remove: 404,
        withdrawPick: 404,
      });

      // 何も変わっていない。
      await gotoStudio(page);
      await expect(page.locator("[data-folder-title]")).toHaveText([
        "見本とお題",
      ]);
      await gotoCollection(page, "見本とお題");
      await expect(entry(page, "見本とお題", "主催の見本")).toBeVisible();

      // 主催は誰のピックでも外せる。
      await entry(page, "見本とお題", "メンバーの傑作")
        .getByRole("button", { name: "外す" })
        .click();
      await answerConfirm(page, "外す");
      await expect(entry(page, "見本とお題", "メンバーの傑作")).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});

test.describe("受付の開始と、締切で受付を止める (#530)", () => {
  test("締切で止めたコレクションは締切の後にメンバーの出す・取り下げるを断り、受付前は出させない", async ({
    page,
    browser,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E 受付の期間 ${Date.now()}`,
    });
    await addCollection(page, {
      title: "締切で止める回",
      deadline: FUTURE_DEADLINE,
      closeAtDeadline: true,
    });
    await addCollection(page, {
      title: "これからの回",
      opens: "2099-01-01T00:00",
    });
    const invite = await inviteUrl(page);

    // 編集のダイアログに設定が埋まっている。
    await gotoCollection(page, "締切で止める回");
    const edit = await openCollectionEdit(collection(page, "締切で止める回"));
    await expect(edit.getByLabel(/^締切で受付を止める/)).toBeChecked();
    await edit.getByRole("button", { name: "やめる" }).click();
    await gotoCollection(page, "これからの回");
    const later = await openCollectionEdit(collection(page, "これからの回"));
    await expect(later.getByLabel(/^受付の開始/)).toHaveValue(
      "2099-01-01T00:00"
    );
    await later.getByRole("button", { name: "やめる" }).click();

    // 締切の無いコレクションで「止める」を選ぶと、理由を出して断る。
    const invalid = await openCollectionCreate(page);
    await invalid.getByLabel("タイトル").fill("締切の無い回");
    await invalid.getByLabel(/^締切で受付を止める/).check();
    await invalid.getByRole("button", { name: "足す" }).click();
    await expect(invalid.locator("[data-form-status]")).toHaveText(
      "締切で受付を止めるには締切を入れてください"
    );
    await page.reload();

    const closingId = await folder(page, "締切で止める回").getAttribute(
      "data-collection-id"
    );
    const laterId = await folder(page, "これからの回").getAttribute(
      "data-collection-id"
    );

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await joinAsMember(member, id, invite);
      const sketchId = await saveMemberSketch(member, id, "応募作");
      const work = { id: sketchId, title: "応募作" };

      // 締切の前は出せる。締切で終えることを言う。
      await gotoCollection(member, "締切で止める回");
      await expect(
        collection(member, "締切で止める回").locator("[data-deadline-line]")
      ).toContainText("締切で受付を終えます");
      await addOwn(member, "締切で止める回", work);

      // 受付前は「作品を出す」が無く、いつからかを出す。API を直に叩いても断る。
      await gotoCollection(member, "これからの回");
      const upcoming = collection(member, "これからの回");
      await expect(upcoming.locator("[data-deadline-chip]")).toHaveText(
        "受付前"
      );
      await expect(upcoming.locator("[data-opens-line] time")).toBeVisible();
      await expect(upcoming.locator("[data-open-entry]")).toHaveCount(0);
      expect(
        await callApi(
          member,
          "POST",
          `/api/studios/${id}/collections/${laterId}/entries`,
          { sketch: sketchId }
        )
      ).toBe(409);

      // 主催が締切を過去へ動かすと、締切で受付を終える。
      await gotoCollection(page, "締切で止める回");
      const move = await openCollectionEdit(collection(page, "締切で止める回"));
      await move.getByLabel(/^締切 \(/).fill(PAST_DEADLINE);
      await move.getByRole("button", { name: "保存" }).click();
      await expect(
        collection(page, "締切で止める回").locator("[data-deadline-chip]")
      ).toHaveText("受付を終えました");

      // メンバーには出す口も取り下げる口も出ない。直に叩いても 409 で断る。
      await gotoCollection(member, "締切で止める回");
      const closed = collection(member, "締切で止める回");
      await expect(closed.locator("[data-deadline-chip]")).toHaveText(
        "受付を終えました"
      );
      await expect(closed.locator("[data-deadline-line]")).toContainText(
        "締切で受付を終えました"
      );
      await expect(closed.locator("[data-open-entry]")).toHaveCount(0);
      await expect(
        entry(member, "締切で止める回", "応募作").locator("[data-withdraw]")
      ).toHaveCount(0);
      expect(
        await callApi(
          member,
          "POST",
          `/api/studios/${id}/collections/${closingId}/entries`,
          { sketch: sketchId }
        )
      ).toBe(409);
      expect(
        await callApi(
          member,
          "DELETE",
          `/api/studios/${id}/collections/${closingId}/entries/${sketchId}`
        )
      ).toBe(409);
      await expect(entry(member, "締切で止める回", "応募作")).toBeVisible();

      // 主催は締切の後も外せる。
      await page.reload();
      await expect(
        entry(page, "締切で止める回", "応募作").locator("[data-withdraw]")
      ).toBeVisible();
      expect(
        await callApi(
          page,
          "DELETE",
          `/api/studios/${id}/collections/${closingId}/entries/${sketchId}`
        )
      ).toBe(200);
    } finally {
      await context.close();
    }
  });
});

test.describe("1 人が出せる作品の数 (#531)", () => {
  test("上限に達したメンバーは新しい作品を出せず、出し直しはでき、取り下げると出せる", async ({
    page,
    browser,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E 1 人の上限 ${Date.now()}`,
    });
    await addCollection(page, { title: "1 人 1 作品", entryLimit: 1 });
    const invite = await inviteUrl(page);
    await gotoCollection(page, "1 人 1 作品");
    await expect(
      collection(page, "1 人 1 作品").locator("[data-entry-limit-line]")
    ).toHaveText("1 人 1 作品まで");
    const edit = await openCollectionEdit(collection(page, "1 人 1 作品"));
    await expect(edit.getByLabel(/^1 人が出せる作品の数/)).toHaveValue("1");
    await edit.getByRole("button", { name: "やめる" }).click();
    const cid = await collection(page, "1 人 1 作品").getAttribute(
      "data-collection-id"
    );

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await joinAsMember(member, id, invite);
      const first = await saveMemberSketch(member, id, "一つ目");
      const second = await saveMemberSketch(member, id, "二つ目");
      await addOwn(member, "1 人 1 作品", { id: first, title: "一つ目" });

      // 上限に達した。まだ出していない作品は選べず、取り下げてから出すよう言う。出し直しは選べる。
      const panel = await openEntryPanel(collection(member, "1 人 1 作品"));
      await expect(panel.locator("[data-entry-limit-note]")).toContainText(
        "取り下げてから出せます"
      );
      await expect(panel.locator(`input[value='${second}']`)).toBeDisabled();
      await expect(panel.locator(`input[value='${first}']`)).toBeEnabled();
      await panel.getByRole("button", { name: "やめる" }).click();

      // API を直に叩いても断る。
      expect(
        await callApi(
          member,
          "POST",
          `/api/studios/${id}/collections/${cid}/entries`,
          { sketch: second }
        )
      ).toBe(409);

      // 取り下げると、別の作品を出せる (差し替えは「取り下げ → 出す」)。
      await entry(member, "1 人 1 作品", "一つ目")
        .getByRole("button", { name: "取り下げる" })
        .click();
      await answerConfirm(member, "外す");
      await expect(entry(member, "1 人 1 作品", "一つ目")).toHaveCount(0);
      await addOwn(member, "1 人 1 作品", { id: second, title: "二つ目" });

      // 主催のピックは数えない (主催がメンバーの作品をピックとして置ける)。
      await page.reload();
      await addCollection(page, { title: "ピックの回", entryLimit: 1 });
      const pick = await openEntryPanel(collection(page, "ピックの回"));
      await pick
        .getByLabel(/作品ページの URL/)
        .fill(
          new URL(`/@${FAKE_SECOND_VIEWER.login}/${first}`, page.url()).href
        );
      await pick.getByRole("button", { name: "置く" }).click();
      await expect(entry(page, "ピックの回", "一つ目")).toBeVisible();
      await member.reload();
      await addOwn(member, "ピックの回", { id: second, title: "二つ目" });
    } finally {
      await context.close();
    }
  });
});

test.describe("公開作品だけを受け付ける (#532)", () => {
  test("限定公開の作品は選べず案内が出て、公開の作品は出せる", async ({
    page,
    browser,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E 公開作品だけ ${Date.now()}`,
    });
    await addCollection(page, { title: "公開作品の回", publicOnly: true });
    const invite = await inviteUrl(page);
    await gotoCollection(page, "公開作品の回");
    await expect(
      collection(page, "公開作品の回").locator("[data-public-only-line]")
    ).toBeVisible();
    const edit = await openCollectionEdit(collection(page, "公開作品の回"));
    await expect(edit.getByLabel(/^公開作品だけを受け付ける/)).toBeChecked();
    await edit.getByRole("button", { name: "やめる" }).click();
    const cid = await collection(page, "公開作品の回").getAttribute(
      "data-collection-id"
    );

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await joinAsMember(member, id, invite);
      const hidden = await saveMemberSketch(member, id, "限定の作品");
      const shown = await saveMemberSketch(member, id, "公開の作品", "public");

      await gotoCollection(member, "公開作品の回");
      const panel = await openEntryPanel(collection(member, "公開作品の回"));
      await expect(panel.locator("[data-public-only-note]")).toContainText(
        "公開に切り替えると出せます"
      );
      await expect(panel.locator(`input[value='${hidden}']`)).toBeDisabled();
      await panel.getByRole("button", { name: "やめる" }).click();

      expect(
        await callApi(
          member,
          "POST",
          `/api/studios/${id}/collections/${cid}/entries`,
          { sketch: hidden }
        )
      ).toBe(409);

      await addOwn(member, "公開作品の回", { id: shown, title: "公開の作品" });
    } finally {
      await context.close();
    }
  });
});

test.describe("受賞などの印と結果の発表 (#533)", () => {
  test("主催が付けた印は発表まで主催だけに見え、発表するとメンバーに見えて印の順に並ぶ", async ({
    page,
    browser,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E 受賞の印 ${Date.now()}`,
    });
    await addCollection(page, { title: "コンテストの回" });
    const cid = await collection(page, "コンテストの回").getAttribute(
      "data-collection-id"
    );
    const invite = await inviteUrl(page);

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await joinAsMember(member, id, invite);
      const first = await saveMemberSketch(member, id, "一つ目");
      const second = await saveMemberSketch(member, id, "二つ目");
      await addOwn(member, "コンテストの回", { id: first, title: "一つ目" });
      await addOwn(member, "コンテストの回", { id: second, title: "二つ目" });

      // 主催が後に出された作品へ印を付ける。主催には印が見え、印の作品が先頭に並ぶ。
      await gotoCollection(page, "コンテストの回");
      await entry(page, "コンテストの回", "二つ目")
        .getByRole("button", { name: "印を付ける" })
        .click();
      const dialog = page.locator("dialog[data-award-dialog]");
      await expect(dialog).toBeVisible();
      await dialog.getByLabel(/^印/).fill("最優秀賞");
      await dialog.getByLabel(/^並び順/).fill("1");
      await dialog.locator("[data-award-save]").click();
      const hostEntries = collection(page, "コンテストの回").locator(
        "[data-entries] li"
      );
      await expect(
        entry(page, "コンテストの回", "二つ目").locator("[data-award-mark]")
      ).toHaveText("最優秀賞");
      await expect(hostEntries.first()).toContainText("二つ目");
      await expect(
        collection(page, "コンテストの回").locator("[data-results-pending]")
      ).toBeVisible();

      // 発表の前は、メンバーには印も並びの変化も見えない。印を付ける口も無い。
      await member.reload();
      const memberEntries = collection(member, "コンテストの回").locator(
        "[data-entries] li"
      );
      await expect(memberEntries.first()).toContainText("一つ目");
      await expect(
        collection(member, "コンテストの回").locator("[data-award-mark]")
      ).toHaveCount(0);
      await expect(
        collection(member, "コンテストの回").locator("[data-award-edit]")
      ).toHaveCount(0);
      expect(
        await callApi(
          member,
          "PUT",
          `/api/studios/${id}/collections/${cid}/entries/${first}/award`,
          { award: "自分で付けた賞", rank: 1 }
        )
      ).toBe(404);
      expect(
        await callApi(
          member,
          "POST",
          `/api/studios/${id}/collections/${cid}/results`
        )
      ).toBe(404);

      // 主催が結果を発表すると、メンバーにも印が見え、印の順に並ぶ。
      await collectionMenu(
        collection(page, "コンテストの回"),
        "結果を発表する"
      );
      await answerConfirm(page, "発表する");
      await expect(
        collection(page, "コンテストの回").locator("[data-results-line]")
      ).toHaveText("結果を発表しました");
      await member.reload();
      await expect(memberEntries.first()).toContainText("二つ目");
      await expect(
        entry(member, "コンテストの回", "二つ目").locator("[data-award-mark]")
      ).toHaveText("最優秀賞");
    } finally {
      await context.close();
    }
  });
});
