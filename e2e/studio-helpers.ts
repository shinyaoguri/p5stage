/**
 * スタジオ (#207 / #282 / #283) の e2e で共有する手順。`studios.spec.ts`・
 * `studio-collections.spec.ts`・`studio-visibility.spec.ts`・`studio-list.spec.ts`。
 *
 * 主催は `FAKE_VIEWER` (e2e-user)、メンバーは `FAKE_SECOND_VIEWER` (e2e-second)。
 * メンバーは別のブラウザ文脈で動かす (cookie が混ざらないように)。スタジオはテストごとに
 * 作るので、並列に走るほかのテストとは触る行が重ならない。
 */

import {
  expect,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";

import { randomUUID } from "node:crypto";

import {
  FAKE_LOGIN_COOKIE,
  FAKE_SECOND_VIEWER,
  FRESH_LOGIN_PREFIX,
} from "./fake-github/viewer";
import {
  answerConfirm,
  confirmDialog,
  login,
  openEditor,
  saveNewSketch,
} from "./helpers";
import { FAKE_GITHUB_ORIGIN } from "./origins";

export const STUDIOS_PATH = "/studios";

/** 主催としてスタジオを作り、そのスタジオのページに居る状態にする。ID を返す。 */
export async function createStudioAsHost(
  page: Page,
  fields: { title: string; description?: string }
): Promise<string> {
  await openEditor(page);
  await login(page);
  await page.goto(STUDIOS_PATH);

  const form = page.locator("#studio-create-form");
  await form.getByLabel("タイトル").fill(fields.title);
  if (fields.description !== undefined) {
    await form.getByLabel("説明 (任意)").fill(fields.description);
  }
  await form.getByRole("button", { name: "作る" }).click();

  await expect(page).toHaveURL(/\/studios\/[A-Za-z0-9_-]{16}$/);
  await expect(page.locator("#studio-title")).toHaveText(fields.title);
  return new URL(page.url()).pathname.split("/")[2] ?? "";
}

/**
 * 主催がスタジオの設定 (#397) を開き、フォームに手当てが付くまで待つ。
 * 招待 URL の作り直し・見える範囲と参加の仕方・スタジオの情報・受付・複製はここにある。
 */
export async function openSettings(
  page: Page,
  studioId: string
): Promise<void> {
  await page.goto(`/studios/${studioId}/settings`);
  await formsReady(page);
}

/**
 * 主催のスタジオページ (見出しの行) に出ている招待 URL。別のページ (コレクションのページ
 * など — #917) にいれば、スタジオのページへ戻ってから読む。
 */
export async function inviteUrl(page: Page): Promise<string> {
  if (!onStudioPage(page)) await gotoStudio(page);
  return page.locator("#studio-invite input[data-invite-url]").inputValue();
}

/** スタジオのページそのもの (`/studios/:id`) を開いているか。 */
export function onStudioPage(page: Page): boolean {
  return /^\/studios\/[^/]+$/.test(new URL(page.url()).pathname);
}

/**
 * メンバー役のブラウザ文脈。偽 GitHub が 2 人目の利用者でログインさせるよう、
 * 認可画面に届く cookie を先に置いておく (`loginAsSecondViewer` と同じ仕掛け)。
 *
 * メンバーが 2 人要るテストは、2 人目に `freshLogin()` の使い捨ての利用者を渡す。
 */
export async function memberContext(
  browser: Browser,
  login: string = FAKE_SECOND_VIEWER.login
): Promise<BrowserContext> {
  const context = await browser.newContext();
  await context.addCookies([
    {
      name: FAKE_LOGIN_COOKIE,
      value: login,
      url: FAKE_GITHUB_ORIGIN,
    },
  ]);
  return context;
}

/**
 * メンバーとしてログインして招待 URL から参加し、スタジオページに居る状態にする。
 * エディタを開いた状態から始めるので、そのまま作品を作れる。
 */
export async function joinAsMember(
  member: Page,
  studioId: string,
  invite: string
): Promise<void> {
  await openEditor(member);
  await login(member);
  await member.goto(invite);
  await member.getByRole("button", { name: "参加する" }).click();
  await expect(member).toHaveURL(`/studios/${studioId}`);
}

/** 使い捨ての利用者の login (`fake-github/viewer.ts`)。呼ぶたびに新しい人になる。 */
export function freshLogin(): string {
  return `${FRESH_LOGIN_PREFIX}${randomUUID().replaceAll("-", "").slice(0, 16)}`;
}

/**
 * コレクションのページ (#917) のコレクション。中身 (作品・作品を出す・「…」メニュー) は
 * このページにある。スタジオのページから辿るには `gotoCollection` を先に呼ぶ。
 */
export function collection(page: Page, title: string): Locator {
  return page.locator("[data-collection]").filter({
    has: page.getByRole("heading", { name: title, exact: true }),
  });
}

/** スタジオのページのフォルダの一覧の 1 行 (#917)。 */
export function folder(page: Page, title: string): Locator {
  return page.locator("[data-collection-folder]").filter({
    has: page.locator("[data-folder-title]").getByText(title, { exact: true }),
  });
}

/** いま開いているページの URL からスタジオの ID を読む (`/studios/:id/...`)。 */
export function studioIdOf(page: Page): string {
  const match = /^\/studios\/([^/]+)/.exec(new URL(page.url()).pathname);
  if (match?.[1] === undefined) {
    throw new Error(`スタジオのページではありません: ${page.url()}`);
  }
  return match[1];
}

/** スタジオのページへ移る。もう開いていれば読み直す (描き直した中身を見るため)。 */
export async function gotoStudio(page: Page, studioId?: string): Promise<void> {
  await page.goto(`${STUDIOS_PATH}/${studioId ?? studioIdOf(page)}`);
}

/**
 * コレクションのページを開く (#917)。いま開いているスタジオのページ (かその下のページ) から、
 * フォルダの一覧の行を押して移る。同じコレクションのページを開いていれば読み直すだけ。
 */
export async function gotoCollection(
  page: Page,
  title: string,
  studioId?: string
): Promise<void> {
  const onIt =
    (await collection(page, title).count()) > 0 &&
    (studioId === undefined || studioIdOf(page) === studioId);
  if (onIt) {
    await page.reload();
  } else {
    await gotoStudio(page, studioId);
    await folder(page, title).getByRole("link").click();
  }
  await expect(collection(page, title)).toBeVisible();
}

/**
 * スタジオのページのフォームに手当てが付くまで待つ (#285)。
 *
 * フォームを送るとページは `location.reload()` で描き直す。描き直した直後は見出しが
 * 見えていても、手当てを付けるスクリプトがまだ走っていないことがあり、そこで送ると
 * ネイティブ送信になって入力が消える (続けて 2 つ足すところでたまに落ちていた)。
 */
export async function formsReady(page: Page): Promise<void> {
  await expect(page.locator("main[data-forms-ready]")).toHaveCount(1);
}

/** 主催がコレクションを末尾に足す。足したコレクションが描き直されるまで待つ。 */
export async function addCollection(
  page: Page,
  fields: {
    title: string;
    description?: string;
    deadline?: string;
    /** 受付の開始 (#530。`datetime-local` の値)。 */
    opens?: string;
    /** 締切で受付を止める (#530)。 */
    closeAtDeadline?: boolean;
    /** 1 人が出せる作品の数 (#531)。 */
    entryLimit?: number;
    /** 公開作品だけを受け付ける (#532)。 */
    publicOnly?: boolean;
    /** 作業中を見せ合う (#859)。 */
    shareWork?: boolean;
    draft?: boolean;
    hostsOnly?: boolean;
    /** 雛形の作品ページの URL か作品 ID (#276)。 */
    template?: string;
    /** 1 作品を見せる秒数 (#1435)。 */
    playSeconds?: number;
    /** 映すステージのページの URL (#1432)。 */
    stage?: string;
  }
): Promise<void> {
  const panel = await openCollectionCreate(page);
  await panel.getByLabel("タイトル").fill(fields.title);
  if (fields.description !== undefined) {
    await panel.getByLabel("説明 (任意)").fill(fields.description);
  }
  if (fields.deadline !== undefined) {
    await panel.getByLabel(/^締切 \(/).fill(fields.deadline);
  }
  if (fields.opens !== undefined) {
    await panel.getByLabel(/^受付の開始/).fill(fields.opens);
  }
  if (fields.closeAtDeadline === true) {
    await panel.getByLabel(/^締切で受付を止める/).check();
  }
  if (fields.publicOnly === true) {
    await panel.getByLabel(/^公開作品だけを受け付ける/).check();
  }
  if (fields.shareWork === true) {
    await panel.getByLabel(/^作業中を見せ合う/).check();
  }
  if (fields.entryLimit !== undefined) {
    await panel
      .getByLabel(/^1 人が出せる作品の数/)
      .fill(String(fields.entryLimit));
  }
  if (fields.draft === true) {
    await panel.getByLabel(/準備中/).check();
  }
  if (fields.hostsOnly === true) {
    await panel.getByLabel(/主催だけが見る/).check();
  }
  if (fields.template !== undefined) {
    await panel.getByLabel(/^雛形/).fill(fields.template);
  }
  if (fields.playSeconds !== undefined) {
    await panel
      .getByLabel(/^1 作品を見せる秒数/)
      .fill(String(fields.playSeconds));
  }
  if (fields.stage !== undefined) {
    await panel.getByLabel(/^映すステージ/).fill(fields.stage);
  }
  await panel.getByRole("button", { name: "足す" }).click();
  // 足すと、できたコレクションのページへ移る (#917)。
  await expect(collection(page, fields.title)).toBeVisible();
}

/**
 * 主催の「コレクションを足す」のダイアログを開く (#397)。スタジオのページにしかないので、
 * 別のページ (コレクションのページなど) にいればスタジオのページへ戻ってから開く。
 */
export async function openCollectionCreate(page: Page): Promise<Locator> {
  if (!onStudioPage(page)) await gotoStudio(page);
  await formsReady(page);
  await page.locator("#collection-create-open").click();
  const dialog = page.locator("dialog#collection-create");
  await expect(dialog).toBeVisible();
  return dialog;
}

/**
 * コレクションの「作品を出す」/「ピックを置く」のダイアログを開く (#397 / ADR 0086)。
 * ダイアログはページに 1 つで、開いたコレクションへ出す。
 */
export async function openEntryPanel(target: Locator): Promise<Locator> {
  const page = target.page();
  await formsReady(page);
  await target.locator("[data-open-entry]").click();
  const dialog = page.locator("#studio-entry-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

/** 出すダイアログで、自分の作品を選ぶ (候補は作品 ID を値に持つラジオ)。 */
export async function chooseSketch(
  panel: Locator,
  sketchId: string
): Promise<void> {
  await panel.locator(`input[name='sketch'][value='${sketchId}']`).check();
}

/** 主催のコレクションの「…」メニューを開き、項目を押す (#397)。 */
export async function collectionMenu(
  target: Locator,
  item: string
): Promise<void> {
  await formsReady(target.page());
  await target.locator("[data-collection-menu-toggle]").click();
  await target
    .locator("[data-collection-menu] .menu-panel")
    .getByRole("button", { name: item, exact: true })
    .or(
      target
        .locator("[data-collection-menu] .menu-panel")
        .getByRole("link", { name: item, exact: true })
    )
    .click();
}

/** コレクションの編集のダイアログを「…」メニューから開く。 */
export async function openCollectionEdit(target: Locator): Promise<Locator> {
  await collectionMenu(target, "コレクションを編集");
  const dialog = target.locator("dialog[data-collection-edit]");
  await expect(dialog).toBeVisible();
  return dialog;
}

/** 変えたら自動で保存するダイアログを閉じる。残りを送り、変わったページを読み直すまで待つ。 */
export async function closeSaved(dialog: Locator): Promise<void> {
  const loaded = dialog.page().waitForEvent("load");
  await dialog.getByRole("button", { name: "閉じる" }).click();
  await loaded;
}

/** 主催だけのページ (進み具合・系譜) へのリンクの行き先。「…」メニューの中にある。 */
export async function collectionMenuHref(
  target: Locator,
  marker: "progress" | "lineage"
): Promise<string> {
  await formsReady(target.page());
  return (
    (await target
      .locator(`[data-collection-menu] [data-${marker}-link]`)
      .getAttribute("href")) ?? ""
  );
}

/** メンバーが自分の作品を選んで出し、一覧に並ぶまで待つ。 */
export async function addOwn(
  page: Page,
  collectionTitle: string,
  sketch: { readonly id: string; readonly title: string }
): Promise<void> {
  const sketchTitle = sketch.title;
  if ((await collection(page, collectionTitle).count()) === 0) {
    await gotoCollection(page, collectionTitle);
  }
  const target = collection(page, collectionTitle);
  const panel = await openEntryPanel(target);
  // 候補の文言には公開範囲が添えられるので、値 (作品 ID) で選ぶ。
  await chooseSketch(panel, sketch.id);
  // 出していなければ「出す」、新しい保存があれば「出し直す」(#277 の決定 2 と同じ)。
  await panel.locator("#studio-entry-confirm").click();
  await expect(entry(page, collectionTitle, sketchTitle)).toBeVisible();
}

/** コレクションの中の、出された作品 1 件 (カードと印の行を含む `<li>`)。 */
export function entry(
  page: Page,
  collectionTitle: string,
  sketchTitle: string
): Locator {
  return collection(page, collectionTitle)
    .locator("[data-entries] li")
    .filter({ hasText: sketchTitle });
}

/** ページの中から API を叩く (出どころの検査は通る)。応答の状態を返す。 */
export async function callApi(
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

/**
 * 参加済みのメンバーが作品を 1 つ保存し、スタジオページへ戻る。作品 ID を返す。
 * 既定は限定公開 — スタジオの中でだけ見つかる作品 (ADR 0035 の決定 3) と、外に開いた
 * スタジオで外に出ない作品 (ADR 0043 の決定 6) を確かめるため。
 */
export async function saveMemberSketch(
  member: Page,
  studioId: string,
  title: string,
  visibility: "public" | "unlisted" = "unlisted"
): Promise<string> {
  await openEditor(member);
  // 最初のサムネイルは保存の後に送られる。待たずに移ると、送られずにカードが空になる。
  const thumbnail = member
    .waitForResponse((response) => /\/thumbnail\?/.test(response.url()), {
      timeout: 10_000,
    })
    .catch(() => null);
  const sketchId = await saveNewSketch(member, title, visibility);
  await thumbnail;
  await member.goto(`/studios/${studioId}`);
  return sketchId;
}

/** 設定の欄の変更が、自動で保存されるまで待つ (#1463)。 */
export async function autoSaved(panel: Locator): Promise<void> {
  await expect(panel.locator("[data-save-state]")).toHaveAttribute(
    "data-save-state",
    "saved"
  );
}

/**
 * 主催が設定 (#397) で見える範囲と参加の仕方を変える。広げる操作なら確認に答え、
 * その文言を返す。保存できたらスタジオページへ戻る。
 */
export async function setAccess(
  page: Page,
  visibility: "members" | "unlisted" | "public",
  joinPolicy: "invite" | "open"
): Promise<string | null> {
  const studioUrl = /^\/studios\/[^/]+/.exec(new URL(page.url()).pathname)?.[0];
  if (studioUrl === undefined) throw new Error("スタジオのページにいません");
  await page.goto(`${studioUrl}/settings`);
  await formsReady(page);
  const panel = page.locator("#studio-access");
  await panel
    .locator(`input[name='visibility'][value='${visibility}']`)
    .check();
  // 選ぶとすぐ保存する。広げるときだけ確かめの問いが出るので、出たら答える。
  const settled = page.locator(
    `#studio-access-form[data-current-visibility='${visibility}']`
  );
  await expect(confirmDialog(page).or(settled).first()).toBeVisible();
  let confirmed: string | null = null;
  if (await confirmDialog(page).isVisible()) {
    confirmed = await answerConfirm(page, "広げる");
  }
  await expect(settled).toBeVisible();
  await panel
    .locator(`input[name='joinPolicy'][value='${joinPolicy}']`)
    .check();
  await autoSaved(panel);
  await page.goto(studioUrl);
  await expect(page.locator("#studio-visibility")).toHaveAttribute(
    "data-visibility",
    visibility
  );
  return confirmed;
}
