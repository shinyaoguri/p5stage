/**
 * スタジオ (#207 / #282、ADR 0035・0043) — コレクションと作品を出すこと・締切。
 *
 * 確かめる約束:
 *
 * - **準備中のコレクションはメンバーに見えない** (画面にも、作品を出す口にも)
 * - メンバーは自分の作品を出す・出し直す・取り下げることができ、出した時点の版が残る
 * - **締切後の印は保存せず、出した時刻と締切から求める** — 締切を後から動かすと印が
 *   付け直される (ADR 0035 の決定 4・ADR 0043 の決定 5)
 * - 主催は誰の作品でも「主催のピック」として置ける。メンバーは他人の作品を出せず、
 *   コレクションも作れない・書き換えられない (画面に無い口を直に叩いても)
 *
 * 主催とメンバーの役の割り振りと共有の手順は `studio-helpers.ts`。
 */

import { expect, test, type Locator, type Page } from "@playwright/test";

import { FAKE_SECOND_VIEWER } from "./fake-github/viewer";
import {
  openEditor,
  saveAgain,
  saveButton,
  saveNewSketch,
  typeIntoEditor,
} from "./helpers";
import {
  createStudioAsHost,
  inviteUrl,
  joinAsMember,
  memberContext,
} from "./studio-helpers";

/** 過ぎた締切と、まだ先の締切 (`datetime-local` の値)。 */
const PAST_DEADLINE = "2020-01-01T00:00";
const FUTURE_DEADLINE = "2099-12-31T23:59";

/** スタジオページのコレクション 1 つ。 */
function collection(page: Page, title: string): Locator {
  return page.locator("[data-collection]").filter({
    has: page.getByRole("heading", { name: title, exact: true }),
  });
}

/**
 * スタジオのページのフォームに手当てが付くまで待つ (#285)。
 *
 * フォームを送るとページは `location.reload()` で描き直す。描き直した直後は見出しが
 * 見えていても、手当てを付けるスクリプトがまだ走っていないことがあり、そこで送ると
 * ネイティブ送信になって入力が消える (続けて 2 つ足すところでたまに落ちていた)。
 */
async function formsReady(page: Page): Promise<void> {
  await expect(page.locator("main[data-forms-ready]")).toHaveCount(1);
}

/** 主催がコレクションを末尾に足す。足したコレクションが描き直されるまで待つ。 */
async function addCollection(
  page: Page,
  fields: {
    title: string;
    description?: string;
    deadline?: string;
    draft?: boolean;
  }
): Promise<void> {
  await formsReady(page);
  const panel = page.locator("#collection-create");
  await panel.locator("summary").click();
  await panel.getByLabel("タイトル").fill(fields.title);
  if (fields.description !== undefined) {
    await panel.getByLabel("説明 (任意)").fill(fields.description);
  }
  if (fields.deadline !== undefined) {
    await panel.getByLabel(/締切/).fill(fields.deadline);
  }
  if (fields.draft === true) {
    await panel.getByLabel(/準備中/).check();
  }
  await panel.getByRole("button", { name: "足す" }).click();
  await expect(collection(page, fields.title)).toBeVisible();
}

/** コレクションの「作品を出す」/「ピックを置く」の欄を開く。 */
async function openEntryPanel(target: Locator): Promise<Locator> {
  await formsReady(target.page());
  const panel = target.locator("[data-entry-panel]");
  await panel.locator("summary").click();
  return panel;
}

/** メンバーが自分の作品を選んで出し、一覧に並ぶまで待つ。 */
async function addOwn(
  page: Page,
  collectionTitle: string,
  sketch: { readonly id: string; readonly title: string }
): Promise<void> {
  const sketchTitle = sketch.title;
  const target = collection(page, collectionTitle);
  const panel = await openEntryPanel(target);
  // 選択肢の文言には公開範囲が添えられるので、値 (作品 ID) で選ぶ。
  await panel.getByLabel("出す作品").selectOption(sketch.id);
  await panel.getByRole("button", { name: "出す", exact: true }).click();
  await expect(entry(page, collectionTitle, sketchTitle)).toBeVisible();
}

/** コレクションの中の、出された作品 1 件 (カードと印の行を含む `<li>`)。 */
function entry(
  page: Page,
  collectionTitle: string,
  sketchTitle: string
): Locator {
  return collection(page, collectionTitle)
    .locator("[data-entries] li")
    .filter({ hasText: sketchTitle });
}

/** ページの中から API を叩く (出どころの検査は通る)。応答の状態を返す。 */
async function callApi(
  page: Page,
  method: string,
  path: string,
  body?: unknown
): Promise<number> {
  return page.evaluate(
    async ({ method, path, body }) => {
      const response = await fetch(path, {
        method,
        ...(body === undefined
          ? {}
          : {
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            }),
      });
      return response.status;
    },
    { method, path, body }
  );
}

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
    const panel = page.locator("#collection-create");
    await panel.locator("summary").click();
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

    const first = collection(page, "第 1 回");
    // 説明はプレーンテキストで改行だけを保つ。締切は閲覧者の時刻帯で出す。
    await expect(first.locator(".collection-description")).toHaveText(
      "円を描く\n3 つ以上",
      { useInnerText: true }
    );
    await expect(first.locator("[data-deadline-line] time")).toHaveAttribute(
      "datetime",
      new Date(2099, 11, 31, 23, 59).toISOString()
    );
    await expect(
      collection(page, "第 2 回").locator("[data-deadline-line]")
    ).toHaveCount(0);

    // 並びは足した順。「下へ」で入れ替わる。端のボタンは押せない。
    const titles = page.locator("[data-collection] .collection-header h3");
    await expect(titles).toHaveText(["第 1 回", "第 2 回"]);
    await expect(first.getByRole("button", { name: "上へ" })).toBeDisabled();
    await first.getByRole("button", { name: "下へ" }).click();
    await expect(titles).toHaveText(["第 2 回", "第 1 回"]);

    // 編集欄には締切がこのブラウザの時刻帯で埋まっている。
    const edit = collection(page, "第 1 回").locator("details", {
      hasText: "コレクションを編集",
    });
    await edit.locator("summary").click();
    await expect(edit.getByLabel(/締切/)).toHaveValue(FUTURE_DEADLINE);

    // 消すときは、出された作品の記録が消え作品は残ることを確かめさせる。
    page.once("dialog", (dialog) => {
      expect(dialog.message()).toContain("作品そのものは");
      void dialog.accept();
    });
    await collection(page, "第 2 回")
      .getByRole("button", { name: "削除" })
      .click();
    await expect(titles).toHaveText(["第 1 回"]);

    // URL のスタジオと違うスタジオの口からは、自分のコレクションでも触れない。
    const otherId = "NoSuchStudio0000";
    const cid = await collection(page, "第 1 回").getAttribute(
      "data-collection-id"
    );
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

      await expect(member.locator("[data-collection]")).toHaveCount(0);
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
      const edit = collection(page, "来週のお題").locator("details", {
        hasText: "コレクションを編集",
      });
      await edit.locator("summary").click();
      await edit.getByLabel(/準備中/).uncheck();
      await edit.getByRole("button", { name: "保存" }).click();
      await expect(
        collection(page, "来週のお題").locator("[data-draft-mark]")
      ).toHaveCount(0);

      await member.reload();
      await expect(collection(member, "来週のお題")).toBeVisible();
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
      await expect(
        collection(member, "過ぎたお題").locator("[data-deadline-line]")
      ).toContainText("過ぎています");
      await addOwn(member, "過ぎたお題", circle);
      await addOwn(member, "先のお題", circle);

      const afterDeadline = entry(member, "過ぎたお題", "円のお題");
      const onTime = entry(member, "先のお題", "円のお題");
      await expect(afterDeadline.locator("[data-after-deadline]")).toHaveText(
        "締切後"
      );
      await expect(onTime.locator("[data-after-deadline]")).toHaveCount(0);
      await expect(onTime).toContainText(FAKE_SECOND_VIEWER.login);
      // 出したばかりは今の版と同じなので「出した版」は出さない。
      await expect(onTime.locator("[data-added-revision]")).toHaveCount(0);

      // 限定公開の作品が、主催のスタジオページにも並ぶ (スタジオの中でだけ見つかる)。
      await page.reload();
      await expect(
        entry(page, "過ぎたお題", "円のお題").locator("[data-after-deadline]")
      ).toBeVisible();

      // 主催が締切を過去へ動かすと、もう出ている作品にも締切後の印が付く (保存していない)。
      const edit = collection(page, "先のお題").locator("details", {
        hasText: "コレクションを編集",
      });
      await edit.locator("summary").click();
      await edit.getByLabel(/締切/).fill(PAST_DEADLINE);
      await edit.getByRole("button", { name: "保存" }).click();
      await expect(
        entry(page, "先のお題", "円のお題").locator("[data-after-deadline]")
      ).toBeVisible();
      // 締切を外せば印も外れる。
      await collection(page, "先のお題")
        .locator("details", { hasText: "コレクションを編集" })
        .locator("summary")
        .click();
      await collection(page, "先のお題").getByLabel(/締切/).fill("");
      await collection(page, "先のお題")
        .getByRole("button", { name: "保存" })
        .click();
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
      await member.goto(`/studios/${id}`);
      const revisionLink = entry(member, "先のお題", "円のお題").locator(
        "[data-added-revision]"
      );
      await expect(revisionLink).toHaveAttribute("href", /\?rev=/);

      // 出し直すと、版が今のものに揃って「出した版」は消える。
      await addOwn(member, "先のお題", circle);
      await expect(revisionLink).toHaveCount(0);

      // 取り下げると一覧から消える (作品は残る)。
      member.once("dialog", (dialog) => void dialog.accept());
      await entry(member, "過ぎたお題", "円のお題")
        .getByRole("button", { name: "取り下げる" })
        .click();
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
      let panel = await openEntryPanel(collection(page, "見本とお題"));
      await panel.getByLabel("自分の作品から").selectOption(hostSketch);
      await panel.getByRole("button", { name: "置く" }).click();
      await expect(
        entry(page, "見本とお題", "主催の見本").locator(".mark-pick")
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
        entry(page, "見本とお題", "メンバーの傑作").locator(".mark-pick")
      ).toBeVisible();
      // 別のサイトの URL は断る。
      await page.reload();
      panel = await openEntryPanel(collection(page, "見本とお題"));
      await panel
        .getByLabel(/作品ページの URL/)
        .fill(`https://example.com/@someone/${memberSketch}`);
      await panel.getByRole("button", { name: "置く" }).click();
      await expect(panel.locator("[data-form-status]")).toHaveText(
        "このサイトの作品の URL を入れてください"
      );

      // メンバー: ピックは見えるが、主催が置いたピックは外せない。
      await member.reload();
      const pick = entry(member, "見本とお題", "主催の見本");
      await expect(pick.locator(".mark-pick")).toBeVisible();
      await expect(pick.locator("[data-withdraw]")).toHaveCount(0);

      // メンバー: ピックとして置かれた自分の作品を、出した作品として置き直すことは
      // できない (記録が化けない)。
      panel = await openEntryPanel(collection(member, "見本とお題"));
      await panel.getByLabel("出す作品").selectOption(memberSketch);
      await panel.getByRole("button", { name: "出す", exact: true }).click();
      await expect(panel.locator("[data-form-status]")).toContainText(
        "主催のピックとして置かれています"
      );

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
      await page.reload();
      await expect(
        page.locator("[data-collection] .collection-header h3")
      ).toHaveText(["見本とお題"]);
      await expect(entry(page, "見本とお題", "主催の見本")).toBeVisible();

      // 主催は誰のピックでも外せる。
      page.once("dialog", (dialog) => void dialog.accept());
      await entry(page, "見本とお題", "メンバーの傑作")
        .getByRole("button", { name: "外す" })
        .click();
      await expect(entry(page, "見本とお題", "メンバーの傑作")).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});

/**
 * 参加済みのメンバーが限定公開の作品を 1 つ保存し、スタジオページへ戻る。作品 ID を返す。
 * 限定公開にするのは、スタジオの中でだけ見つかる作品 (ADR 0035 の決定 3) を確かめるため。
 */
async function saveMemberSketch(
  member: Page,
  studioId: string,
  title: string
): Promise<string> {
  await openEditor(member);
  const sketchId = await saveNewSketch(member, title, "unlisted");
  await member.goto(`/studios/${studioId}`);
  return sketchId;
}
