/** 画面の証跡: スタジオとコレクション。書き方は `e2e/screenshots.spec.ts` の冒頭。 */

import { expect, type Page } from "@playwright/test";

import {
  answerConfirm,
  confirmDialog,
  login,
  loginAsSecondViewer,
  openEditor,
  openInspector,
  openShareMenu,
  replaceEditorContent,
  saveAgain,
  saveNewSketch,
  setProjectName,
  startLive,
  typeIntoEditor,
  waitForSeal,
} from "../helpers";
import { createStage } from "../cast-stage";
import { WEB_ORIGIN } from "../origins";
import { exhibition } from "../stage-example";
import {
  autoSaved,
  addCollection,
  addOwn,
  callApi,
  collection,
  createStudioAsHost,
  entry,
  formsReady,
  folder,
  freshLogin,
  gotoCollection,
  gotoStudio,
  inviteUrl,
  joinAsMember,
  memberContext,
  chooseSketch,
  collectionMenu,
  openCollectionCreate,
  openEntryPanel,
  saveMemberSketch,
} from "../studio-helpers";
import {
  captureFor,
  README_SAMPLE,
  SEED_AUTHOR,
  SEED_SKETCH,
  settle,
  type ShotArea,
} from "./capture";
import { test } from "./steady";
import { setTheme } from "../theme";

const SHOTS = [
  {
    file: "studio-join.png",
    caption:
      "スタジオの招待ページ (未ログイン — ログインを挟んで参加する #207 / #282)",
  },
  {
    file: "studio-page.png",
    caption:
      "スタジオページ (主催 — 招待 URL・主催とメンバー・コレクションのフォルダの一覧。中身はコレクションのページで見る #207 / #282 / #917)",
  },
  {
    file: "studio-collection-menu.png",
    caption:
      "コレクションのページ (主催 — 見出しに「ピックを置く」と「…」メニュー。編集・進み具合・削除などはメニューの中。締切後に出した作品に「締切後」、主催が置いた作品に「主催のピック」の印。作品の下の日時は出した日時 / 置いた日時の 1 つだけ。名乗ったメンバーの作品は作者欄が「名前 @login」の 1 回だけ #397 / #579 / #591 / #917)",
  },
  {
    file: "studio-folders-light.png",
    caption:
      "スタジオページのフォルダの一覧 (所属者 — 1 行に題・受付の札・締切・件数・「N 人が作業中」と縮小画。準備中は主催にだけ並ぶ #762 / #917。明)",
  },
  {
    file: "studio-folders-dark.png",
    caption: "スタジオページのフォルダの一覧 (暗)",
  },
  {
    file: "studio-collection-page-light.png",
    caption:
      "コレクションのページ (所属者 — 作業中の作品と出された作品を 1 つの格子に混ぜる。作業中は「作業中」の札で、絞り込みのチップで見せ分ける #762 / #917。明)",
  },
  {
    file: "studio-collection-page-dark.png",
    caption: "コレクションのページ (暗)",
  },
  {
    file: "studio-collection-focus-light.png",
    caption:
      "コレクションのページで作業中の 1 本を大きく見た状態 (タイルを押すとページを移らずに画面いっぱいに重ね、この 1 本だけを実行 iframe で動かす。題・作者・前 / 次・閉じると、左に作品・右にコード。作業中は書き換えに追従する #918。明)",
  },
  {
    file: "studio-collection-focus-dark.png",
    caption: "コレクションのページで 1 本を大きく見た状態 (暗)",
  },
  {
    file: "studio-collection-focus-narrow.png",
    caption:
      "コレクションのページで 1 本を大きく見た状態 (390 — 作品の下にコードを積む)",
  },
  {
    file: "studio-entry-order.png",
    caption:
      "主催が作品の並びと、順に見せるときの長さを決めるダイアログ (秒数が空ならコレクションの間隔 #1417 / #1435)",
  },
  {
    file: "studio-entry-order-narrow.png",
    caption: "作品の並びと長さのダイアログ (390)",
  },
  {
    file: "studio-collection-readme.png",
    caption:
      "コレクションを解説を読みながら順に見る (左に解説、右は作品ページと同じ部品でコードと作品を分けた形。解説の終わりに次の作品へのボタン #1419)",
  },
  {
    file: "studio-collection-readme-overlay.png",
    caption: "同じもので、コードを作品に重ねた形 (#1419)",
  },
  {
    file: "studio-collection-readme-narrow.png",
    caption: "同じものの狭い画面 (作品を上に残して読み進める #1419)",
  },
  {
    file: "studio-lesson.png",
    caption:
      "教材を読みながら書き換える (左に解説、右はエディタそのもの。コードを作品に重ねた形 #1425)",
  },
  {
    file: "studio-lesson-split.png",
    caption: "同じもので、コードと作品を分けた形 (#1425)",
  },
  {
    file: "studio-lesson-narrow.png",
    caption: "同じものの狭い画面 (解説を全面に重ね、隠すと書ける #1425)",
  },
  {
    file: "editor-live-frame-notice-light.png",
    caption:
      "エディタで作業中の画像を初めて見せるときの案内と、帯のカメラボタン (#919。明)",
  },
  {
    file: "editor-live-frame-notice-dark.png",
    caption:
      "エディタで作業中の画像を初めて見せるときの案内と、帯のカメラボタン (暗)",
  },
  {
    file: "studio-order.png",
    caption:
      "スタジオの設定の「コレクションの並び」(上へ / 下へで入れ替えると自動で保存し、見出しの隣に状態を出す #397 / #1463)",
  },
  {
    file: "studio-autosave.png",
    caption:
      "スタジオの設定の自動保存 (サーバーの不調で保存できない間。理由と「再試行」を見出しの隣に残す #1463)",
  },
  {
    file: "studio-join-name.png",
    caption:
      "スタジオの招待ページ — このスタジオの中だけで使う名前を名乗れる (任意。主催が示した入力例が見本に出る #538 / ADR 0082)",
  },
  {
    file: "studio-member-names.png",
    caption:
      "スタジオページの名簿 (主催 — 名乗った名前を @login に添えて 1 人 1 行に並べる。名前は所属者にだけ見え、主催とメンバーは「あなたの名前」で名乗り直せる。立場を変えるボタンは名簿に出さない #538 / #578)",
  },
  {
    file: "studio-live.png",
    caption:
      "スタジオページの「いま書いています」(所属者 — スタジオに出した作品・雛形から派生した作品をいまエディタで書いている人を、トップの「いま作っています」と同じ棚で並べる。誰も書いていなければ欄ごと出さない #534 / ADR 0090)",
  },
  {
    file: "studio-submissions.png",
    caption:
      "提出状況 (40 人 × 15 回。塗り = 出した・半分 = 締切後・枠 = まだ #1333)",
  },
  {
    file: "studio-submissions-narrow.png",
    caption: "提出状況の狭い画面 (名前と見出しを残して表だけを巻き取る #1333)",
  },
  {
    file: "studio-roster-class.png",
    caption:
      "40 人の授業の名簿 (主催 — 先頭の 10 人と「ほか 30 人」に畳む。長い名前は名前の側だけを省略して @login は切らない。名乗っていない人に印 #578)",
  },
  {
    file: "studio-entry.png",
    caption:
      "コレクションのページの「作品を出す」(メンバー — エディタと同じ部品のダイアログで、保存済みの自分の作品を選ぶ。出した作品には「提出済み」を添える #207 / #397)",
  },
  {
    file: "studio-access.png",
    caption:
      "スタジオの設定 (主催 — 見える範囲 (所属者だけ・URL を知る人・公開 #455) と参加の仕方。広げても、これまでの限定公開の作品は外から見えないままと示す #283)",
  },
  {
    file: "studio-outsider.png",
    caption:
      "スタジオページ (URL を知る人 — 未ログイン。限定公開のまま出された作品は出ず、メンバーは人数だけ。誰でも参加できるので「ログインして参加する」#283)",
  },
  {
    file: "studio-hosts.png",
    caption:
      "スタジオの設定の「主催」と「メンバー」(作成者が見る — 自分の行に「作成者」の印、メンバーの行に「主催にする」と「外す」。立場の変更は名簿からここへ移した #271 / #578)",
  },
  {
    file: "studio-archive-duplicate.png",
    caption:
      "スタジオの設定 (主催 — 受付を閉じる欄と、次の回のための複製。写すもの・写さないもの・締切のずらし方を示す #272)",
  },
  {
    file: "studio-hosts-only.png",
    caption:
      "コレクションのページ (主催 — 「主催だけが見ています」のコレクション。メンバーの作品は主催にだけ見え、見出しの「…」メニューの「メンバーに見せる」で一斉に見せる #273 / #397)",
  },
  {
    file: "studio-hidden-code.png",
    caption:
      "コレクションのページ (メンバー — コードを隠した主催のピック。作品ページへのリンクを出さず、動きだけを見せる #273)",
  },
  {
    file: "studio-markdown.png",
    caption:
      "スタジオページ (Markdown で書いたスタジオの説明 — 見出し・リスト・リンク・引用。生の HTML は文字のまま #274)",
  },
  {
    file: "studio-markdown-collection.png",
    caption:
      "コレクションのページ (Markdown で書いたコレクションの説明 — インラインのコードとコードの塊 #274 / #917)",
  },
  {
    file: "studio-progress.png",
    caption:
      "コレクションの進み具合 (主催だけ — メンバーごとの版の時系列。出した版・出した後の保存の印と締切の線 #275)",
  },
  {
    file: "studio-diff.png",
    caption:
      "出した版と最新の差分 (主催だけ — サーバで組んだ行の差分。足した行・消した行を + / - で示す #275)",
  },
  {
    file: "studio-template.png",
    caption:
      "コレクションのページ (メンバー — コレクションの雛形と「この雛形から始める」。作品ページの「派生させる」と同じ流れ #276)",
  },
  {
    file: "studio-lineage.png",
    caption:
      "雛形からの派生の系譜 (主催だけ — 所属者の派生を孫まで入れ子で並べ、コレクションに出した作品に印 #276)",
  },
  {
    file: "editor-submit.png",
    caption:
      "エディタの「スタジオへ出す」(保存前の作品 — 公開範囲とライセンスを選んで保存してから出す。出し先はスタジオごと #277)",
  },
  {
    file: "studio-member-removal.png",
    caption:
      "スタジオの設定 (主催 — メンバーの欄。メンバーの行に「外す」。外した人は招待 URL から戻れず、ここから戻す #364)",
  },
  {
    file: "studio-gist-clone-settings.png",
    caption:
      "スタジオの設定 (主催 — 作品の Gist をまとめて取得。許している間に出された作品の件数と、スクリプトの取得 #446)",
  },
  {
    file: "studio-gist-clone-notice.png",
    caption:
      "コレクションのページ (メンバー — 作品を出すダイアログ。主催が Gist をまとめて取得できることの告知 #446 / #397)",
  },
  {
    file: "studio-hosting-closed.png",
    caption:
      "スタジオの設定 (主催の操作を提供していない環境 — 理由と、メンバーを外す・範囲を狭める・受付を閉じる・削除するだけが並ぶ #1172)",
  },
  {
    file: "studio-delete.png",
    caption:
      "スタジオの設定 (作成者だけ — スタジオを削除する欄。見えなくなるものと、作品は作者のもとに残ることを書く #364)",
  },
  {
    file: "studio-report-dialog.png",
    caption:
      "スタジオのページ (メンバー — 「このスタジオを通報」から開くダイアログ。どの回のどこかは言葉に書いてもらう #529)",
  },
  {
    file: "studio-report-admin.png",
    caption:
      "通報の管理画面 (種類「スタジオ」の行。「制限する」/「問題なしとして戻す」#529)",
  },
  {
    file: "studio-restricted.png",
    caption:
      "スタジオのページ (メンバー — 運営により制限中の帯。説明文は描かず、理由・件数・通報者は出さない。外に開いたスタジオには「p5stage が主催するものではありません」#529)",
  },
  {
    file: "studio-listing-confirm.png",
    caption:
      "スタジオの設定 (主催 — 「URL を知る人」から「公開」へ広げる前の確かめ。一覧・トップの棚・検索に載ることを言う #455)",
  },
  {
    file: "studio-list.png",
    caption:
      "公開のスタジオの一覧 (/explore/studios — 受付中の回があるスタジオを締切が近い順に。カードは題・主催・受付中の回と締切・作品数 #455)",
  },
] as const;

const { shotPath } = captureFor<typeof SHOTS>();

function scenes(): void {
  test("スタジオ @shots", async ({ page, browser }) => {
    // 撮る枚数が多く、手元でも 24 秒かかる。遅い runner では既定の 30 秒に収まらない。
    test.setTimeout(60_000);
    // 主催がスタジオを作り、2 人目が招待 URL から参加する (#207 / #282)。
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await login(page);
    await page.goto("/studios");
    const form = page.locator("#studio-create-form");
    await form.getByLabel("タイトル").fill("クリエイティブコーディング入門");
    await form
      .getByLabel("説明 (任意)")
      .fill(
        "2027 前期\n毎週のお題に作品を出します。締切を過ぎても出せますが、締切後の印が付きます。"
      );
    await form.getByRole("button", { name: "作る" }).click();
    await expect(page.locator("#studio-invite")).toBeVisible();
    const invite = await page
      .locator("#studio-invite input[data-invite-url]")
      .inputValue();
    const studioUrl = new URL(page.url()).pathname;

    // コレクションを 3 つ。締切を過ぎたもの・先のもの・準備中のもの。
    for (const fields of [
      {
        title: "第 1 回 円を描く",
        description: "circle() を 3 つ以上使ってください。",
        deadline: "2025-10-10T23:59",
      },
      {
        title: "第 2 回 色を混ぜる",
        description: "lerpColor() でグラデーションを作ります。",
        deadline: "2099-04-17T23:59",
      },
      { title: "第 3 回 (準備中)", draft: true },
    ]) {
      const create = await openCollectionCreate(page);
      await create.getByLabel("タイトル").fill(fields.title);
      if (fields.description !== undefined) {
        await create.getByLabel("説明 (任意)").fill(fields.description);
      }
      if (fields.deadline !== undefined) {
        await create.getByLabel(/^締切 \(/).fill(fields.deadline);
      }
      if (fields.draft === true) await create.getByLabel(/準備中/).check();
      await create.getByRole("button", { name: "足す" }).click();
      await expect(
        page.getByRole("heading", { name: fields.title, exact: true })
      ).toBeVisible();
    }

    // 主催がコミュニティの作品をピックとして置く (種の公開作品)。
    await gotoCollection(page, "第 1 回 円を描く");
    const first = collection(page, "第 1 回 円を描く");
    const pickDialog = await openEntryPanel(first);
    await pickDialog
      .getByLabel(/作品ページの URL/)
      .fill(`${WEB_ORIGIN}/@${SEED_AUTHOR}/${SEED_SKETCH}`);
    await pickDialog.getByRole("button", { name: "置く" }).click();
    await expect(first.locator("[data-pick-mark]")).toBeVisible();

    const visitor = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: { width: 1280, height: 800 },
    });
    try {
      const joining = await visitor.newPage();
      await joining.goto(invite);
      await expect(joining.locator("#join-login")).toBeVisible();
      await settle(joining);
      await joining.screenshot({ path: shotPath("studio-join.png") });

      await openEditor(joining);
      await loginAsSecondViewer(joining);
      await joining.goto(invite);
      // 名乗って参加する。主催が見るカードの作者欄が「名前 @login」になる (#591 / ADR 0082)。
      await joining
        .getByLabel("このスタジオの中だけで使う名前 (任意)")
        .fill("1A23 山田 太郎");
      await joining.getByRole("button", { name: "参加する" }).click();
      await expect(joining.locator("#studio-role")).toBeVisible();

      // メンバーが作品を保存し、締切を過ぎた回 (締切後) と先の回に出す。
      await openEditor(joining);
      const sketchId = await saveNewSketch(joining, "三つの円", "unlisted");
      await joining.goto(studioUrl);
      for (const title of ["第 1 回 円を描く", "第 2 回 色を混ぜる"]) {
        await gotoCollection(joining, title);
        const dialog = await openEntryPanel(collection(joining, title));
        await chooseSketch(dialog, sketchId);
        await dialog.getByRole("button", { name: "出す", exact: true }).click();
        // 第 1 回には主催のピックが先にあるので、出した作品そのものが並ぶまで待つ。
        await expect(entry(joining, title, "三つの円")).toBeVisible();
      }
      // 出したコレクションで開き直すと、候補に「提出済み」が添えられる (#397)。
      await joining.evaluate(() => window.scrollTo(0, 0));
      await openEntryPanel(collection(joining, "第 2 回 色を混ぜる"));
      await settle(joining);
      await joining.screenshot({ path: shotPath("studio-entry.png") });
    } finally {
      await visitor.close();
    }

    await gotoStudio(page);
    await expect(page.locator("#studio-members .count")).toHaveText("1");
    await page.evaluate(() => window.scrollTo(0, 0));
    await settle(page);
    await page.screenshot({
      path: shotPath("studio-page.png"),
      fullPage: true,
    });

    // 主催のコレクションごとの操作は見出しの「…」メニューにまとめる (#397 / ADR 0086)。
    await gotoCollection(page, "第 1 回 円を描く");
    const firstRound = collection(page, "第 1 回 円を描く");
    await firstRound.locator("[data-collection-menu-toggle]").click();
    await expect(
      firstRound.getByRole("button", { name: "コレクションを編集" })
    ).toBeVisible();
    await settle(page);
    await firstRound.screenshot({
      path: shotPath("studio-collection-menu.png"),
    });
    await page.keyboard.press("Escape");

    // 並べ替えは設定ページで、動かすと自動で保存する (#397・#1463)。
    await page.goto(`${studioUrl}/settings`);
    await formsReady(page);
    const order = page.locator("#studio-order");
    await order
      .getByRole("button", { name: "「第 1 回 円を描く」を下へ" })
      .click();
    await autoSaved(order);
    await settle(page);
    await order.screenshot({ path: shotPath("studio-order.png") });
    await page.goto(studioUrl);

    // 作成者が見る設定の「主催」と「メンバー」。メンバーの行に「主催にする」が出る
    // (#271。名簿から設定へ移した — #578)。
    await page.goto(`${studioUrl}/settings`);
    await formsReady(page);
    await expect(
      page.locator("#studio-member-removal [data-host-change]")
    ).toHaveText("主催にする");
    const hostRoles = page.locator("#studio-host-roles");
    // 端へ寄せると固定のヘッダーが欄の上に写り込むので、画面の中ほどへ動かす。
    await hostRoles.evaluate((element) =>
      element.scrollIntoView({ block: "center" })
    );
    await settle(page);
    const hosts = await hostRoles.boundingBox();
    const members = await page.locator("#studio-member-removal").boundingBox();
    if (hosts === null || members === null) {
      throw new Error("主催とメンバーの欄が見つかりません");
    }
    await page.screenshot({
      path: shotPath("studio-hosts.png"),
      clip: {
        x: Math.min(hosts.x, members.x),
        y: hosts.y,
        width: Math.max(hosts.width, members.width),
        height: members.y + members.height - hosts.y,
      },
    });

    // 主催が設定 (#397) で見える範囲と参加の仕方を変える (#283)。
    await page.goto(`${studioUrl}/settings`);
    await expect(page.locator("main[data-forms-ready]")).toHaveCount(1);
    const access = page.locator("#studio-access");
    // 選ぶとすぐ保存する。広げるときだけ確かめを挟む。
    await access.locator("input[name='visibility'][value='unlisted']").check();
    await answerConfirm(page, "広げる");
    await access.locator("input[name='joinPolicy'][value='open']").check();
    await autoSaved(access);
    // 端へ寄せると固定のヘッダーが欄の上に写り込むので、画面の中ほどへ動かす。
    await access.evaluate((element) =>
      element.scrollIntoView({ block: "center" })
    );
    await settle(page);
    await access.screenshot({ path: shotPath("studio-access.png") });

    // 広げた後の、未ログインの人の見え方を撮る。メンバーの作品は限定公開のまま
    // members の間に出したので、外からは見えない。
    await expect(page.locator("#studio-access-form")).toHaveAttribute(
      "data-current-visibility",
      "unlisted"
    );
    const outsider = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: { width: 1280, height: 800 },
    });
    try {
      const viewing = await outsider.newPage();
      await viewing.goto(studioUrl);
      await expect(viewing.locator("#join-login")).toBeVisible();
      await settle(viewing);
      await viewing.screenshot({
        path: shotPath("studio-outsider.png"),
        fullPage: true,
      });
    } finally {
      await outsider.close();
    }

    // 主催の受付の欄と、次の回のための複製の欄 (#272)。2 つを続けて切り出す。
    // 開いた複製の欄まで 1 画面に収まるよう、撮る間だけ画面を高くする。
    await page.setViewportSize({ width: 1280, height: 1100 });
    await page.reload();
    const reception = page.locator("#studio-reception");
    const duplicate = page.locator("#studio-duplicate");
    await expect(duplicate.locator("[data-deadline-shift]")).toBeVisible();
    await reception.evaluate((element) =>
      element.scrollIntoView({ block: "start" })
    );
    // 固定のヘッダーの下へ逃がす。
    await page.evaluate(() => window.scrollBy(0, -120));
    await settle(page);
    const top = await reception.boundingBox();
    const bottom = await duplicate.boundingBox();
    if (top === null || bottom === null) {
      throw new Error("受付と複製の欄が見つかりません");
    }
    await page.screenshot({
      path: shotPath("studio-archive-duplicate.png"),
      clip: {
        x: top.x - 12,
        y: top.y - 12,
        width: Math.max(top.width, bottom.width) + 24,
        height: bottom.y + bottom.height - top.y + 24,
      },
    });

    // メンバーを外す欄と、作成者だけのスタジオの削除の欄 (#364)。
    const removal = page.locator("#studio-member-removal");
    await expect(
      removal.getByRole("button", { name: "外す", exact: true })
    ).toBeVisible();
    await removal.evaluate((element) =>
      element.scrollIntoView({ block: "center" })
    );
    await settle(page);
    await removal.screenshot({ path: shotPath("studio-member-removal.png") });
    const deletion = page.locator("#studio-delete");
    await deletion.evaluate((element) =>
      element.scrollIntoView({ block: "center" })
    );
    await settle(page);
    await deletion.screenshot({ path: shotPath("studio-delete.png") });

    // 主催の操作を提供していない環境では、狭める操作だけが並ぶ (#1172)。
    await page.setExtraHTTPHeaders({
      "X-Test-Environment": "production",
      "X-Test-Hosting": "beta",
      "X-Test-Others": "production",
    });
    await page.reload();
    await formsReady(page);
    await expect(page.locator("#studio-hosting-unavailable")).toBeVisible();
    // 再読み込みで残るスクロール位置のままだと、固定のヘッダーが途中に写り込む。
    await page.evaluate(() => window.scrollTo(0, 0));
    await settle(page);
    await page.screenshot({
      path: shotPath("studio-hosting-closed.png"),
      fullPage: true,
    });
    await page.setExtraHTTPHeaders({});
  });

  test("Gist のまとめての取得 @shots", async ({ page, browser }) => {
    // 主催が設定で許し、メンバーが出す欄で告知を見て出す (#446)。
    await page.setViewportSize({ width: 1280, height: 800 });
    const id = await createStudioAsHost(page, { title: "前期 演習" });
    await addCollection(page, { title: "第 3 回 ノイズ" });
    const invite = await inviteUrl(page);
    await page.goto(`/studios/${id}/settings`);
    await formsReady(page);
    const reloaded = page.waitForEvent("load");
    await page
      .locator("#studio-gist-clone")
      .getByRole("button", { name: "取得を許す" })
      .click();
    await answerConfirm(page, "取得を許す");
    await reloaded;

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await member.setViewportSize({ width: 1280, height: 800 });
      await joinAsMember(member, id, invite);
      const title = "ノイズの習作";
      const sketchId = await saveMemberSketch(member, id, title);
      await gotoCollection(member, "第 3 回 ノイズ");
      const panel = await openEntryPanel(collection(member, "第 3 回 ノイズ"));
      await chooseSketch(panel, sketchId);
      await expect(panel.locator("[data-gist-clone-notice]")).toBeVisible();
      await settle(member);
      await panel.screenshot({
        path: shotPath("studio-gist-clone-notice.png"),
      });
      await panel.getByRole("button", { name: "出す", exact: true }).click();
      await expect(
        collection(member, "第 3 回 ノイズ")
          .locator("[data-entries] li")
          .filter({ hasText: title })
      ).toBeVisible();
    } finally {
      await context.close();
    }

    await page.reload();
    await formsReady(page);
    const section = page.locator("#studio-gist-clone");
    await expect(section.locator("[data-gist-clone-count]")).toContainText(
      "今の対象は 1 件です。"
    );
    await section.evaluate((element) =>
      element.scrollIntoView({ block: "center" })
    );
    await settle(page);
    await section.screenshot({
      path: shotPath("studio-gist-clone-settings.png"),
    });
  });

  test("スタジオの通報と制限 @shots", async ({ page, browser }) => {
    // メンバーが通報し、運営 (主催の e2e-user は管理者でもある) が制限する (#529)。
    await page.setViewportSize({ width: 1280, height: 800 });
    const id = await createStudioAsHost(page, {
      title: "夏のジェネラティブ・コンテスト",
      description: "入賞者には賞品があります。応募は下のフォームから。",
    });
    await callApi(page, "PATCH", `/api/studios/${id}`, {
      visibility: "unlisted",
      joinPolicy: "open",
    });
    await page.goto(`/studios/${id}`);
    const invite = await inviteUrl(page);

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await member.setViewportSize({ width: 1280, height: 800 });
      await joinAsMember(member, id, invite);
      await member.locator("#studio-report-button").click();
      const dialog = member.locator("#report-dialog");
      await dialog.getByLabel("フィッシング・詐欺").check();
      await dialog
        .locator("#report-note")
        .fill("説明文から外部のフォームへ誘導して、個人情報を集めています");
      await settle(member);
      await dialog.screenshot({ path: shotPath("studio-report-dialog.png") });
      await dialog.locator("#report-confirm").click();
      await expect(dialog.locator("#report-done")).toBeVisible();

      await page.goto("/admin/reports");
      const item = page.locator(
        `#open-heading ~ ul .report-item[data-studio-id='${id}']`
      );
      await expect(item).toBeVisible();
      await settle(page);
      await item.screenshot({ path: shotPath("studio-report-admin.png") });
      await item.getByRole("button", { name: "制限する" }).click();
      const hidden = page.locator(
        `#hidden-heading ~ ul .report-item[data-studio-id='${id}']`
      );
      await expect(hidden).toBeVisible();

      try {
        await member.goto(`/studios/${id}`);
        await expect(member.locator("#studio-restricted")).toBeVisible();
        await settle(member);
        const banner = await member.locator("#studio-restricted").boundingBox();
        const header = await member.locator(".studio-header").boundingBox();
        if (banner === null || header === null) {
          throw new Error("帯と見出しが見つかりません");
        }
        await member.screenshot({
          path: shotPath("studio-restricted.png"),
          clip: {
            x: Math.min(banner.x, header.x) - 12,
            y: banner.y - 12,
            width: Math.max(banner.width, header.width) + 24,
            height: header.y + header.height - banner.y + 24,
          },
        });
      } finally {
        await page.goto("/admin/reports");
        await hidden.getByRole("button", { name: "制限を解く" }).click();
        await expect(hidden).toHaveCount(0);
      }
    } finally {
      await context.close();
    }
  });

  test("公開のスタジオの一覧 @shots", async ({ page }) => {
    // 「URL を知る人」から「公開」へ広げて一覧に載せる (#455 / ADR 0116)。
    await page.setViewportSize({ width: 1280, height: 800 });
    const soon = await createStudioAsHost(page, {
      title: "冬のジェネラティブ・コンテスト",
    });
    await addCollection(page, {
      title: "第 1 回 お題「雪」",
      deadline: "2099-01-15T23:59",
    });
    await callApi(page, "PATCH", `/api/studios/${soon}`, {
      visibility: "unlisted",
      joinPolicy: "open",
    });
    await page.goto(`/studios/${soon}/settings`);
    await formsReady(page);
    const access = page.locator("#studio-access");
    await access.locator("input[name='visibility'][value='public']").check();
    await expect(confirmDialog(page)).toBeVisible();
    await settle(page);
    await confirmDialog(page).screenshot({
      path: shotPath("studio-listing-confirm.png"),
    });
    await answerConfirm(page, "広げる");
    await expect(page.locator("#studio-access-form")).toHaveAttribute(
      "data-current-visibility",
      "public"
    );

    // 締切の遠い回のスタジオと、受付中の回の無いスタジオも並べる。ログインは済んでいるので
    // 作る欄から直に作る (`createStudioAsHost` はログインから始める)。
    const create = async (title: string): Promise<string> => {
      await page.goto("/studios");
      const form = page.locator("#studio-create-form");
      await form.getByLabel("タイトル").fill(title);
      await form.getByRole("button", { name: "作る" }).click();
      await expect(page.locator("#studio-title")).toHaveText(title);
      return new URL(page.url()).pathname.split("/")[2] ?? "";
    };
    const later = await create("p5.js 読書会");
    await addCollection(page, {
      title: "3 章の課題",
      deadline: "2099-03-01T18:00",
    });
    const plain = await create("タイポグラフィ勉強会 2026");
    for (const id of [later, plain]) {
      await callApi(page, "PATCH", `/api/studios/${id}`, {
        visibility: "public",
        joinPolicy: "invite",
      });
    }

    await page.goto("/explore/studios");
    const cards = [soon, later, plain].map((id) =>
      page.locator(`#studio-list [data-studio-id='${id}']`)
    );
    for (const card of cards) await expect(card).toBeVisible();
    await settle(page);
    // 一覧は共有の D1 にあるほかのテストのスタジオも並ぶので、撮ったものの範囲だけを切り出す。
    const boxes = await Promise.all(cards.map((card) => card.boundingBox()));
    const heading = await page.locator("main h1").boundingBox();
    if (heading === null || boxes.some((box) => box === null)) {
      throw new Error("カードが見つかりません");
    }
    const placed = boxes.filter((box) => box !== null);
    const left = Math.min(heading.x, ...placed.map((box) => box.x));
    const right = Math.max(...placed.map((box) => box.x + box.width));
    const bottom = Math.max(...placed.map((box) => box.y + box.height));
    await page.screenshot({
      path: shotPath("studio-list.png"),
      clip: {
        x: left - 12,
        y: heading.y - 12,
        width: right - left + 24,
        height: bottom - heading.y + 24,
      },
    });
  });

  test("スタジオの中だけの名前 @shots", async ({ page, browser }) => {
    // メンバーが参加するときに名乗り、名簿に「名前 @login」で並ぶ (#538 / ADR 0082)。
    await page.setViewportSize({ width: 1280, height: 800 });
    const id = await createStudioAsHost(page, { title: "情報演習 A" });
    const invite = await inviteUrl(page);
    await page.goto(`/studios/${id}/settings`);
    await formsReady(page);
    const edit = page.locator("#studio-edit");
    const api = `**/api/studios/${id}`;
    await page.route(api, (route) =>
      route.fulfill({ status: 503, json: { error: "unavailable" } })
    );
    await edit.getByLabel("名前の入力例 (任意)").fill("学籍番号 氏名");
    await expect(edit.locator("[data-save-state='failed']")).toBeVisible();
    await settle(page);
    await edit.screenshot({ path: shotPath("studio-autosave.png") });
    await page.unroute(api);
    await edit.getByRole("button", { name: "再試行" }).click();
    await autoSaved(edit);

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await member.setViewportSize({ width: 1280, height: 800 });
      await openEditor(member);
      await login(member);
      await member.goto(invite);
      await member
        .getByLabel("このスタジオの中だけで使う名前 (任意)")
        .fill("1A23 山田 太郎");
      await settle(member);
      await member.locator("main").screenshot({
        path: shotPath("studio-join-name.png"),
      });
      await member.getByRole("button", { name: "参加する" }).click();
      await expect(member).toHaveURL(`/studios/${id}`);
    } finally {
      await context.close();
    }

    await page.goto(`/studios/${id}`);
    await formsReady(page);
    await expect(page.locator("#studio-members")).toContainText("山田 太郎");
    await page.evaluate(() => window.scrollTo(0, 0));
    await settle(page);
    await page
      .locator("[data-studio-roster]")
      .screenshot({ path: shotPath("studio-member-names.png") });
  });

  test("スタジオのいま書いています @shots", async ({ page, browser }) => {
    // メンバーがスタジオに出した作品をエディタで開いている間、主催のスタジオページに
    // 「いま書いています」が出る (#534 / ADR 0090)。
    await page.setViewportSize({ width: 1280, height: 800 });
    const id = await createStudioAsHost(page, { title: "もくもく会 12 月" });
    await addCollection(page, { title: "今日のお題 ノイズで描く" });
    const invite = await inviteUrl(page);

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await joinAsMember(member, id, invite);
      await openEditor(member);
      await typeIntoEditor(
        member,
        "function setup(){ createCanvas(200,200); noStroke(); }\nfunction draw(){ background(20); for (let i = 0; i < 40; i++) { fill(80 + i * 4, 200, 220); circle(100 + 80 * noise(i, frameCount / 60), 100 + 80 * noise(i + 9, frameCount / 60), 12); } }"
      );
      const title = "ノイズの群れ";
      const sketchId = await saveNewSketch(member, title, "public");
      await member.goto(`/studios/${id}`);
      await addOwn(member, "今日のお題 ノイズで描く", { id: sketchId, title });
      const editor = await context.newPage();
      await editor.goto(`/edit?sketch=${sketchId}`);
      // 開いただけではライブにならない (#691 / ADR 0108)。
      await startLive(editor);

      await expect
        .poll(async () => {
          await page.reload();
          return page.locator("[data-studio-live] .card-live").count();
        })
        .toBe(1);
      await formsReady(page);
      await page.evaluate(() => window.scrollTo(0, 0));
      await settle(page);
      const live = await page.locator("#studio-live").boundingBox();
      if (live === null) throw new Error("「いま書いています」が見えない");
      await page.screenshot({
        path: shotPath("studio-live.png"),
        clip: { x: 0, y: 0, width: 1280, height: live.y + live.height + 16 },
      });
    } finally {
      await context.close();
    }
  });

  test("コレクションのページとフォルダの一覧 @shots", async ({
    page,
    browser,
  }) => {
    // 主催とメンバーで 3 作品を保存し、同じ配信を開いたまま 9 枚撮る。
    // CI では準備を含めると 30 秒を超えるので、この撮影だけ長く取る (#1064)。
    test.setTimeout(60_000);
    // スタジオのページはコレクションをフォルダとして並べ、コレクションのページは作業中と
    // 出された作品を 1 つの格子に混ぜる (#762 / #917)。作業中は、作業中を見せ合う
    // コレクションに出した作品をメンバーがエディタで開いて作る (ADR 0131)。
    await page.setViewportSize({ width: 1280, height: 800 });
    const id = await createStudioAsHost(page, { title: "もくもく会 1 月" });
    await openEditor(page);
    await replaceEditorContent(
      page,
      "function setup(){ createCanvas(200,200); noStroke(); } function draw(){ background(240); fill(30, 120, 200); circle(100, 100, 120); }"
    );
    const pick = await saveNewSketch(page, "主催の見本", "public");
    await gotoStudio(page, id);
    const wall = await createStage(page, "教室の壁", exhibition);
    const collectionTitle = "第 1 回 ノイズで描く";
    await addCollection(page, {
      title: collectionTitle,
      deadline: "2099-01-20T23:59",
      shareWork: true,
      stage: `${WEB_ORIGIN}/stages/${wall}`,
    });
    // 作成直後の URL を使い、提出・撮影のたびにフォルダの一覧を読み直さずに済ませる。
    const collectionUrl = page.url();
    const openCollection = async (target: Page) => {
      await target.goto(collectionUrl);
      await expect(collection(target, collectionTitle)).toBeVisible();
    };
    const cid =
      (await collection(page, collectionTitle).getAttribute(
        "data-collection-id"
      )) ?? "";
    await callApi(
      page,
      "POST",
      `/api/studios/${id}/collections/${cid}/entries`,
      {
        sketch: pick,
      }
    );
    await addCollection(page, { title: "第 2 回 色を混ぜる" });
    await addCollection(page, { title: "第 3 回 (準備中)", draft: true });
    const invite = await inviteUrl(page);

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await joinAsMember(member, id, invite);
      const sketches: { id: string; title: string }[] = [];
      for (const [title, code] of [
        [
          "ノイズの群れ",
          "function setup(){ createCanvas(200,200); noStroke(); }\nfunction draw(){ background(20); for (let i = 0; i < 40; i++) { fill(80 + i * 4, 200, 220); circle(100 + 80 * noise(i, frameCount / 60), 100 + 80 * noise(i + 9, frameCount / 60), 12); } }",
        ],
        [
          "波の習作",
          "function setup(){ createCanvas(200,200); } function draw(){ background(250); for (let x = 0; x < width; x += 10) { circle(x, 100 + sin(x * 0.05) * 40, 8); } }",
        ],
      ] as const) {
        await openEditor(member);
        await replaceEditorContent(member, code);
        const sketchId = await saveNewSketch(member, title, "public");
        await openCollection(member);
        await addOwn(member, collectionTitle, { id: sketchId, title });
        sketches.push({ id: sketchId, title });
      }
      // 1 つ目をエディタで開いている間、見せ合うコレクションでは作業中になる。
      const editor = await context.newPage();
      await editor.setViewportSize({ width: 1280, height: 800 });
      await editor.goto(`/edit?sketch=${sketches[0]?.id ?? ""}`);
      await expect(editor.locator("#editor-root")).toHaveAttribute(
        "data-broadcast",
        "connected"
      );
      // 作業中の画像の、初めてのときの案内と帯のボタン (#919)。案内を読む待ち (10 秒) の間に撮る。
      await expect(editor.locator("#live-frame-notice")).toBeVisible();
      for (const scheme of ["light", "dark"] as const) {
        await setTheme(editor, scheme);
        await editor.screenshot({
          path: shotPath(`editor-live-frame-notice-${scheme}.png`),
        });
      }
      const framed = editor.waitForResponse(
        (response) =>
          response.url().includes("/live-frame?rev=") &&
          response.status() === 204
      );
      await editor.locator("#live-frame-notice-ok").click();
      await framed;
      await expect
        .poll(async () => {
          await gotoStudio(page);
          return folder(page, collectionTitle)
            .locator("[data-folder-working]")
            .count();
        })
        .toBe(1);

      /** 作業中のタイルを押し、作品が動いて追従が始まるまで待つ。 */
      const openFocus = async (target: Page) => {
        await formsReady(target);
        await target.locator("[data-entries] li[data-working] .card").click();
        const focus = target.locator("dialog[data-focus-view]");
        await expect(focus.locator("[data-focus-stage]")).toHaveAttribute(
          "data-state",
          "running"
        );
        await expect(focus.locator("[data-focus-follow]")).toBeVisible();
        await settle(target);
      };

      for (const scheme of ["light", "dark"] as const) {
        await setTheme(page, scheme);
        await gotoStudio(page);
        await formsReady(page);
        await page.evaluate(() => window.scrollTo(0, 0));
        await settle(page);
        await page.locator("#studio-collections").screenshot({
          path: shotPath(`studio-folders-${scheme}.png`),
        });

        await openCollection(page);
        await expect(
          page.locator("[data-entries] li[data-working]")
        ).toHaveCount(1);
        // 作業中のタイルには、いまの画面を撮った画像が出る (#919)。
        await expect(page.locator("img[data-live-frame]")).toBeVisible();
        await page.evaluate(() => window.scrollTo(0, 0));
        await settle(page);
        await page.locator("main").screenshot({
          path: shotPath(`studio-collection-page-${scheme}.png`),
        });

        // 作業中のタイルを押して、1 本を大きく見る (#918)。
        await openFocus(page);
        await page.screenshot({
          path: shotPath(`studio-collection-focus-${scheme}.png`),
        });
        await page.keyboard.press("Escape");
        await expect(page.locator("dialog[data-focus-view]")).toBeHidden();
      }
      await setTheme(page, "light");
      await openCollection(page);
      const order = page.locator("dialog[data-entry-order]");
      const openOrder = async () => {
        await collectionMenu(
          collection(page, collectionTitle),
          "作品の並びと長さ"
        );
        const seconds = order.getByLabel("「ノイズの群れ」を見せる秒数");
        await seconds.fill("90");
        await seconds.blur();
        await autoSaved(order);
        // 保存した直後の言葉が消えるまで待つ。
        await expect(order.locator("[data-save-state]")).not.toHaveAttribute(
          "data-fresh"
        );
        await settle(page);
      };
      await openOrder();
      await order.screenshot({ path: shotPath("studio-entry-order.png") });
      await page.setViewportSize({ width: 390, height: 844 });
      await openCollection(page);
      await openOrder();
      await order.screenshot({
        path: shotPath("studio-entry-order-narrow.png"),
      });
      await openCollection(page);
      await openFocus(page);
      await page.screenshot({
        path: shotPath("studio-collection-focus-narrow.png"),
      });
    } finally {
      await context.close();
    }
  });

  test("コレクションを順に読む @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    const id = await createStudioAsHost(page, {
      title: "表現とプログラミング",
    });
    const ids: string[] = [];
    for (const title of ["潮目の観測", "波を重ねる"]) {
      await openEditor(page);
      await typeIntoEditor(
        page,
        [
          "const C = 8;",
          "function setup() { createCanvas(windowWidth, windowHeight); noStroke(); }",
          "function draw() { for (let i = 0; i < height; i += C) row(i); }",
          "function row(y) { for (let x = 0; x < width; x += C) tile(x, y); }",
          "function tile(x, y) { shade(x, y); rect(x, y, C); }",
          "function shade(x, y) { fill((x * 255) / width, (y * 255) / height, 60); }",
        ].join("\n")
      );
      await openInspector(page, "readme");
      await page.locator("#readme-start").click();
      await replaceEditorContent(page, README_SAMPLE);
      ids.push(await saveNewSketch(page, title, "public"));
    }
    await gotoStudio(page, id);
    for (const sketch of ids) await waitForSeal(page, sketch);
    await addCollection(page, { title: "第 3 回 色と座標" });
    const cid = await collection(page, "第 3 回 色と座標").getAttribute(
      "data-collection-id"
    );
    for (const sketch of ids) {
      await callApi(
        page,
        "POST",
        `/api/studios/${id}/collections/${cid}/entries`,
        { sketch }
      );
    }
    for (const [width, height, file] of [
      [1280, 720, "studio-collection-readme.png"],
      [390, 844, "studio-collection-readme-narrow.png"],
    ] as const) {
      await page.setViewportSize({ width, height });
      await gotoCollection(page, "第 3 回 色と座標");
      await formsReady(page);
      await page.locator("[data-entries] .card").first().click();
      const focus = page.locator("dialog[data-focus-view]");
      await expect(focus.locator("[data-focus-stage]")).toHaveAttribute(
        "data-state",
        "running"
      );
      await expect(focus.locator("[data-focus-readme] h3")).toBeVisible();
      await settle(page);
      await page.screenshot({ path: shotPath(file) });
      if (width < 768) continue;
      await focus.locator("#view-split").click();
      await settle(page);
      await page.screenshot({
        path: shotPath("studio-collection-readme-overlay.png"),
      });
      await focus.locator("#view-split").click();
    }

    // 同じ作品を、読みながら書き換える (#1425)。
    await page.setViewportSize({ width: 1280, height: 720 });
    await gotoStudio(page, id);
    await gotoCollection(page, "第 3 回 色と座標");
    await formsReady(page);
    await page.locator("[data-entries] .card").first().click();
    await page.locator("[data-focus-edit]").click();
    await expect(page.locator("#lesson h3").first()).toBeVisible();
    await expect(page.locator("#editor .view-lines")).toContainText("shade");
    await settle(page);
    await page.screenshot({ path: shotPath("studio-lesson.png") });
    await page.keyboard.press("ControlOrMeta+Shift+Backslash");
    await settle(page);
    await page.screenshot({ path: shotPath("studio-lesson-split.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await settle(page);
    await page.screenshot({ path: shotPath("studio-lesson-narrow.png") });
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.keyboard.press("ControlOrMeta+Shift+Backslash");
  });

  test("授業の人数の名簿 @shots", async ({ page }) => {
    // 40 人の所属は種 (`e2e/seed.sql` の E2ERosterClass01) に置いてある (#578)。
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await login(page);
    await page.goto("/studios/E2ERosterClass01");
    await formsReady(page);
    await expect(
      page.locator("#studio-members [data-roster-more] summary")
    ).toHaveText("ほか 30 人");
    await page.evaluate(() => window.scrollTo(0, 0));
    await settle(page);
    await page
      .locator("[data-studio-roster]")
      .screenshot({ path: shotPath("studio-roster-class.png") });
  });

  test("提出状況 @shots", async ({ page }) => {
    await openEditor(page);
    await login(page);
    for (const [width, height, file] of [
      [1280, 800, "studio-submissions.png"],
      [390, 844, "studio-submissions-narrow.png"],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.goto("/studios/E2ESubmissions01/submissions");
      await expect(page.locator("tbody tr")).toHaveCount(40);
      await settle(page);
      await page.screenshot({ path: shotPath(file) });
    }
  });

  test("主催だけのコレクションとコードを隠すピック @shots", async ({
    page,
    browser,
  }) => {
    // 主催だけのコレクションにメンバーが出し、主催が限定公開の作品をコードを隠して置く (#273)。
    await page.setViewportSize({ width: 1280, height: 800 });
    const id = await createStudioAsHost(page, { title: "後期 演習" });
    await openEditor(page);
    const puzzle = await saveNewSketch(page, "この動きを書けるか", "unlisted");
    await page.goto(`/studios/${id}`);
    await addCollection(page, { title: "期末課題", hostsOnly: true });
    await addCollection(page, { title: "動きを当てる" });
    const invite = await inviteUrl(page);

    await gotoCollection(page, "動きを当てる");
    const panel = await openEntryPanel(collection(page, "動きを当てる"));
    await chooseSketch(panel, puzzle);
    await panel.getByLabel(/コードを隠す/).check();
    await panel.getByRole("button", { name: "置く" }).click();
    await expect(
      collection(page, "動きを当てる").locator("[data-code-hidden-mark]")
    ).toBeVisible();

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await member.setViewportSize({ width: 1280, height: 800 });
      await joinAsMember(member, id, invite);
      for (const title of ["円の習作", "波の習作"]) {
        const sketchId = await saveMemberSketch(member, id, title);
        await addOwn(member, "期末課題", { id: sketchId, title });
      }

      // メンバーが見る、コードを隠したピック。
      await gotoCollection(member, "動きを当てる");
      const hidden = collection(member, "動きを当てる");
      await expect(hidden.locator("[data-code-hidden-mark]")).toBeVisible();
      await hidden.evaluate((element) =>
        element.scrollIntoView({ block: "center" })
      );
      await settle(member);
      await hidden.screenshot({ path: shotPath("studio-hidden-code.png") });
    } finally {
      await context.close();
    }

    // 主催が見る、主催だけのコレクション。
    await gotoCollection(page, "期末課題");
    await formsReady(page);
    const hostsOnly = collection(page, "期末課題");
    await expect(hostsOnly.locator("[data-entries] li")).toHaveCount(2);
    await hostsOnly.evaluate((element) =>
      element.scrollIntoView({ block: "center" })
    );
    await settle(page);
    await hostsOnly.screenshot({ path: shotPath("studio-hosts-only.png") });
  });

  test("Markdown で書いた説明 @shots", async ({ page }) => {
    // スタジオとコレクションの説明を Markdown で書いた姿 (#274)。外のホストの画像や
    // 埋め込みは CI から読めないので、ここでは記法だけを撮る。
    await page.setViewportSize({ width: 1280, height: 900 });
    await createStudioAsHost(page, {
      title: "クリエイティブコーディング入門",
      description: [
        "## 進め方",
        "",
        "- 毎週 1 つ作って、このページの**お題**に出す",
        "- 困ったら [p5.js のリファレンス](https://p5js.org/reference/) を見る",
        "",
        "> 締切を過ぎても出せます。締切後の印が付くだけです。",
      ].join("\n"),
    });
    await addCollection(page, {
      title: "第 1 回 円を描く",
      description: [
        "`circle()` を 3 つ以上使って、画面を埋めてください。",
        "",
        "```js",
        "function draw() {",
        "  circle(mouseX, mouseY, 40);",
        "}",
        "```",
      ].join("\n"),
    });
    // コレクションの説明はコレクションのページに出る (#917)。見出しから説明までを撮る。
    await page.evaluate(() => window.scrollTo(0, 0));
    await settle(page);
    await collection(page, "第 1 回 円を描く").screenshot({
      path: shotPath("studio-markdown-collection.png"),
    });
    // スタジオの説明は、スタジオのページの見出しの下。
    await gotoStudio(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    await settle(page);
    await page.locator(".studio-header").screenshot({
      path: shotPath("studio-markdown.png"),
    });
  });

  test("コレクションの進み具合と版の差分 @shots", async ({ page, browser }) => {
    // メンバーが作品を出した後に 2 回保存し直し、主催が進み具合と差分を見る (#275)。
    await page.setViewportSize({ width: 1280, height: 800 });
    const id = await createStudioAsHost(page, { title: "後期 演習" });
    await addCollection(page, {
      title: "第 3 回 波を描く",
      deadline: "2099-04-17T23:59",
    });
    const invite = await inviteUrl(page);
    const steps = [
      "function setup(){ createCanvas(400,400); } function draw(){ background(240); }",
      "function setup(){ createCanvas(400,400); } function draw(){ background(240); for (let x = 0; x < width; x += 10) { circle(x, 200 + sin(x * 0.05) * 50, 8); } }",
      "function setup(){ createCanvas(400,400); noStroke(); } function draw(){ background(20); for (let x = 0; x < width; x += 10) { circle(x, 200 + sin(x * 0.05 + frameCount * 0.05) * 80, 8); } }",
    ];

    const context = await memberContext(browser);
    try {
      const editor = await context.newPage();
      await joinAsMember(editor, id, invite);
      await openEditor(editor);
      await typeIntoEditor(editor, steps[0] ?? "");
      const sketchId = await saveNewSketch(editor, "波の習作", "unlisted");
      const studio = await context.newPage();
      await studio.goto(`/studios/${id}`);
      await addOwn(studio, "第 3 回 波を描く", {
        id: sketchId,
        title: "波の習作",
      });
      for (const code of steps.slice(1)) {
        await typeIntoEditor(editor, code);
        await saveAgain(editor);
      }
    } finally {
      await context.close();
    }

    await gotoCollection(page, "第 3 回 波を描く", id);
    await formsReady(page);
    await collectionMenu(collection(page, "第 3 回 波を描く"), "進み具合");
    await expect(page.locator("li[data-revision]")).toHaveCount(3);
    await settle(page);
    await page.locator("main").screenshot({
      path: shotPath("studio-progress.png"),
    });

    await page.locator("[data-submitted-diff]").click();
    await expect(page.locator("[data-sketch-diff]")).toBeVisible();
    await settle(page);
    await page.locator("main").screenshot({
      path: shotPath("studio-diff.png"),
    });
  });

  test("コレクションの雛形と派生の系譜 @shots", async ({ page, browser }) => {
    // 主催が雛形を配り、メンバー 2 人が派生させる (1 人は友達の派生からさらに派生) (#276)。
    await page.setViewportSize({ width: 1280, height: 800 });
    const id = await createStudioAsHost(page, { title: "後期 演習" });
    await openEditor(page);
    await typeIntoEditor(
      page,
      "function setup(){ createCanvas(400,400); } function draw(){ background(240); circle(200, 200, 80); }"
    );
    const templateId = await saveNewSketch(page, "円の雛形", "public");
    await page.goto(`/studios/${id}`);
    await addCollection(page, {
      title: "第 4 回 円を動かす",
      description: "雛形から始めて、円を動かしてください。",
      template: templateId,
    });
    const collectionId =
      (await collection(page, "第 4 回 円を動かす").getAttribute(
        "data-collection-id"
      )) ?? "";
    const invite = await inviteUrl(page);

    /** 押して派生を作り、できた作品の ID を返す。 */
    const confirmFork = async (target: Page): Promise<string> => {
      await target.locator("#fork-confirm").click();
      await target.waitForURL(/\/edit\?sketch=/);
      return new URL(target.url()).searchParams.get("sketch") ?? "";
    };

    const contextA = await memberContext(browser);
    const contextB = await memberContext(browser, freshLogin());
    try {
      const memberA = await contextA.newPage();
      await memberA.setViewportSize({ width: 1280, height: 800 });
      await joinAsMember(memberA, id, invite);
      await gotoCollection(memberA, "第 4 回 円を動かす");
      await formsReady(memberA);

      // メンバーが見る、雛形と「この雛形から始める」。
      const target = collection(memberA, "第 4 回 円を動かす");
      await target.evaluate((element) =>
        element.scrollIntoView({ block: "center" })
      );
      await settle(memberA);
      await target.screenshot({ path: shotPath("studio-template.png") });

      await target.locator("[data-start-template]").click();
      const forkA = await confirmFork(memberA);
      await memberA.goto(`/studios/${id}`);
      await callApi(
        memberA,
        "POST",
        `/api/studios/${id}/collections/${collectionId}/entries`,
        { sketch: forkA }
      );

      // もう 1 人は、雛形からと、友達の派生からの 2 つ。
      const memberB = await contextB.newPage();
      await joinAsMember(memberB, id, invite);
      await gotoCollection(memberB, "第 4 回 円を動かす");
      await formsReady(memberB);
      await collection(memberB, "第 4 回 円を動かす")
        .locator("[data-start-template]")
        .click();
      await confirmFork(memberB);
      await memberB.goto(`/s/${forkA}`);
      await expect(
        memberB.locator(".sketch-actions[data-ready='true']")
      ).toBeAttached();
      await memberB.locator("#sketch-fork-button").click();
      await confirmFork(memberB);
    } finally {
      await contextA.close();
      await contextB.close();
    }

    await gotoCollection(page, "第 4 回 円を動かす", id);
    await formsReady(page);
    await collectionMenu(collection(page, "第 4 回 円を動かす"), "系譜");
    await expect(page.locator("[data-lineage-sketch]")).toHaveCount(3);
    await settle(page);
    await page.locator("main").screenshot({
      path: shotPath("studio-lineage.png"),
    });
  });

  test("エディタからスタジオへ出す @shots", async ({ page, browser }) => {
    // 使い捨てのメンバーが、まだ保存していない作品をエディタから出そうとする (#277)。
    const id = await createStudioAsHost(page, { title: "後期 演習" });
    await addCollection(page, {
      title: "第 5 回 色を混ぜる",
      deadline: "2099-01-20T23:59",
    });
    await addCollection(page, { title: "自由制作" });
    const invite = await inviteUrl(page);

    const context = await memberContext(browser, freshLogin());
    try {
      const member = await context.newPage();
      await member.setViewportSize({ width: 1280, height: 800 });
      await joinAsMember(member, id, invite);
      await openEditor(member);
      await typeIntoEditor(
        member,
        "function setup(){ createCanvas(400,400); } function draw(){ background(240, 200, 120); }"
      );
      await setProjectName(member, "色の重なり");
      await openShareMenu(member);
      await member.locator("#studio-submit").click();
      const dialog = member.locator("#studio-submit-dialog");
      await expect(
        dialog.locator("input[name='collection']:checked")
      ).toBeAttached();
      await settle(member);
      await dialog.screenshot({ path: shotPath("editor-submit.png") });
    } finally {
      await context.close();
    }
  });
}

export const studio: ShotArea = { shots: SHOTS, scenes };
