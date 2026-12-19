/**
 * 画面の証跡 (`@shots`)。**何も検証しない**、人が見るための画像を吐くだけ。
 *
 * ここがある理由は、**web (本体) の PR プレビュー URL が出せない**こと。
 * `p5stage-web` はライブ同期の Durable Object (ADR 0017) を持ち、Cloudflare は
 * DO を実装した Worker にプレビュー URL を発行しない。つまり PR で「触って
 * 確かめる」道が無い。代わりに**同じ画面を CI で撮って PR に貼る**
 * (上げ先は Gyazo — .github/workflows/ci.yml)。
 *
 * 撮るのは「PR で見たいもの」だけに絞る。PR コメントに縦に並ぶので、増やすほど
 * 読み飛ばされる。検証は他の spec が受け持つので、ここでは待ち合わせ以上のことを
 * しない (`expect` は「撮る前に着いているか」を見るためだけに使う)。
 *
 * **動きは録画からアニメーション WebP を作る** (#297)。静止画では正誤が分からない場面
 * (ホバーで動き出す・切り替わる など) は、下の「動きの証跡」に場面を足す。Playwright の
 * 録画 (webm) を `ffmpeg` で切り出して連番にし、`img2webp` で束ねる。静止画と同じ
 * `SHOTS` に載せるので、上げ方・貼り方は静止画と変わらない。
 *
 * 普段の E2E からは `grepInvert` で外してある (playwright.config.ts)。
 * 手元で見たいときは `npm run shots` (動きの証跡には `ffmpeg` と `img2webp` が要る。
 * 無ければ動きだけを省く)。
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";

import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { hoverGridCard, openDesignMenu, openGrid } from "./shot-scenes";
import { FAKE_POINTS_PATH } from "./fake-cloudflare/analytics";
import { FAKE_VIEWER } from "./fake-github/viewer";
import {
  addFile,
  addOlderGistRevisions,
  answerConfirm,
  confirmDialog,
  draftIndicator,
  fileTab,
  login,
  loginAsSecondViewer,
  openAccountMenu,
  openEditor,
  openSettings,
  openShareMenu,
  openInfoPanel,
  openSideDrawer,
  openSketchGistId,
  openEditDrawer,
  replaceEditorContent,
  saveAgain,
  saveNewSketch,
  setProjectName,
  startLive,
  toasts,
  typeIntoEditor,
  unlistedTab,
  waitForSeal,
  wakeSketchCards,
} from "./helpers";
import { FAKE_GITHUB_ORIGIN, WEB_ORIGIN } from "./origins";
import {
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
} from "./studio-helpers";

/** 置き場。gitignore 済み (リポジトリに画像はコミットしない)。 */
const OUT = "e2e/shots";

/**
 * 撮る画面と、その説明。
 *
 * **並び順と文言はここが正本**。PR へ貼るのは CI だが、何を撮ったかを知っているのは
 * こちらなので、対応表を workflow 側に持たせない (二重管理になり、片方だけ直る)。
 * 実際に撮れたかどうかは CI がファイルの有無で見る。
 *
 * ファイル名は場面の名前だけにする (頭に通し番号を振らない — #368)。PR に貼る順は
 * この配列の順で決まり、番号は読まれない。番号を振ると並行する PR が同じ「次の番号」を
 * 取り合ってぶつかる。足すときは見せたい位置に挟めばよい。
 */
const SHOTS = [
  { file: "editor-reference.png", caption: "編集中の p5.js 資料と出力 #993" },
  {
    file: "editor-reference-mobile.png",
    caption: "390px での固定した資料とエラー #993",
  },
  {
    file: "editor-reference-motion.webp",
    caption: "関数の検索、固定、入力と設定への復帰 #993",
  },
  { file: "editor-output.png", caption: "右下の最新行とエラー（390px） #992" },
  {
    file: "editor-output-motion.webp",
    caption: "エラー後の出力、履歴を開いて消去 #992",
  },
  { file: "editor.png", caption: "エディタとインスペクタ (1280)" },
  {
    file: "quiet-reference.png",
    caption: "編集面の道具（打鍵中も資料本文と例を残す） #991",
  },
  {
    file: "quiet-reference-narrow.png",
    caption: "編集面の道具（390px、明るい配色） #991",
  },
  {
    file: "inspector-motion.webp",
    caption: "設定の左右移動、開閉とメニューからの復帰 #991",
  },
  {
    file: "editor-top.png",
    caption:
      "上端のロゴ・実行と停止・作品名・プロフィールと、その下のファイルタブ (ADR 0123)",
  },
  {
    file: "editor-bar-quiet.png",
    caption:
      "書いている間の上端の帯 — エディタに打つと帯の地が透け、中身だけが薄く残る (#622 / ADR 0097)。帯に乗せる・押す・キーボードで帯に入ると戻る",
  },
  {
    file: "editor-bar-quiet-motion.webp",
    caption:
      "書いている間の上端の帯 (動き) — 打つと地が透け、作品の上でポインタを動かしても透けたまま、帯に乗せると戻る (録画にマウスのカーソルは映らない)",
  },
  {
    file: "editor-top-narrow.png",
    caption: "エディタ (375) ではインスペクタを下に置く",
  },
  {
    file: "editor-top-narrow-saved.png",
    caption: "エディタ (320) でライブ中の印と版を表示",
  },
  {
    file: "account-menu.png",
    caption:
      "エディタ — 右端のメニュー (サイトの道・明暗・アカウント。作品ページと同じ部品 — ADR 0099 決定 5)",
  },
  {
    file: "account-menu-landscape.png",
    caption:
      "エディタ — 右端のメニュー (844×390 の横向き・ログイン中。器は表示領域の下端までで、内側を下までスクロールした所 — 設定・ログアウトに届く #672)",
  },
  { file: "settings.png", caption: "設定ドロワー" },
  {
    file: "settings-narrow.png",
    caption:
      "設定ドロワー (375 — 下までスクロール: 「自分の見え方」と「新しい作品の既定」の 2 節に分ける #313)",
  },
  {
    file: "sketch-page.png",
    caption:
      "作品ページ (1440 — 作品を全面に描き、上端の帯に題・作者・いいね・派生と表示モード・情報・全画面。左下に版の札、右下に反応 #466)",
  },
  {
    file: "home.png",
    caption:
      "トップ (1440 — 書き始めるヒーローの下に、ライブ中・新着・派生が続いている作品・スタジオ・タグから・できることの帯を縦に並べる。スタジオは出せるものが無い間も見出しと案内を残す #900 / ADR 0155)",
  },
  {
    file: "home-narrow.png",
    caption: "トップ (390 — ヘッダーのナビは帯の下の 2 段目 ADR 0155)",
  },
  {
    file: "home-derivatives.png",
    caption:
      "トップ — 「派生が続いている作品」の棚 (1440 — 元の作品と、その新しい派生を 1 行に並べる #454)",
  },
  {
    file: "home-derivatives-light.png",
    caption: "トップ — 「派生が続いている作品」の棚 (1440・ライト)",
  },
  {
    file: "home-derivatives-narrow.png",
    caption: "トップ — 「派生が続いている作品」の棚 (390 — 派生は 2 件まで)",
  },
  {
    file: "admin.png",
    caption: "管理画面 (1280×800 — 1 画面に収める。スクロールなし)",
  },
  {
    file: "sketch-info.png",
    caption: "エディタの「作品情報を編集」(説明・タグ・AI の関与 #712)",
  },
  {
    file: "sketch-info-panel.png",
    caption: "エディタの「情報」(説明・作者・データ・履歴・Gist・削除 #712)",
  },
  {
    file: "interact.png",
    caption: "操作モード (エディタを薄くしてスケッチを触る)",
  },
  {
    file: "split.png",
    caption: "分割表示 (左にエディタ・右にスケッチ — ⌘/Ctrl + Shift + \\)",
  },
  { file: "split-narrow.png", caption: "分割表示 (390 — 上下に積む)" },
  {
    file: "user.png",
    caption: "ユーザーページ (1280 — 左にプロフィール・右に活動と作品)",
  },
  { file: "user-narrow.png", caption: "ユーザーページ (390 — 縦に積む)" },
  {
    file: "profile-headline.png",
    caption:
      "プロフィールの見出しの作品 (1280 — 作者が選んだ作品の動くサムネイルを名前の上に横いっぱいに置く #493)",
  },
  {
    file: "profile-headline-narrow.png",
    caption: "プロフィールの見出しの作品 (390 — 帯は 2:1)",
  },
  {
    file: "profile-headline-dialog.png",
    caption:
      "見出しの作品を選ぶ (本人にだけ出る。候補は自分の、誰でも開ける公開作品)",
  },
  {
    file: "own-unlisted.png",
    caption:
      "ユーザーページの本人の限定公開の作品 (本人にだけ出るタブと一覧 — #426)",
  },
  { file: "admin-narrow.png", caption: "管理画面 (390 — 縦に積む)" },
  {
    file: "not-found.png",
    caption: "404 ページ (1280 — 短いページでもフッターは画面の下端)",
  },
  { file: "not-found-narrow.png", caption: "404 ページ (390 — 縦に積む)" },
  {
    file: "privacy-research-stats.png",
    caption:
      "プライバシーポリシーの「研究用の統計」の節と停止の操作 (390・送っている — #853 / 作品情報のパネルの「研究用の統計について」から辿る)",
  },
  {
    file: "privacy-research-stats-off.png",
    caption: "同じ節で止めた後 (390・暗 — 再開の操作と、取り除けない旨)",
  },
  {
    file: "sponsor-narrow.png",
    caption:
      "運営への支援のページ (390 — 下端のフッターの「支援する」から辿る #729)",
  },
  {
    file: "design-dark.png",
    caption: "見本帳 /design (暗 — トークンと共通部品 #571)",
  },
  { file: "design-light.png", caption: "見本帳 /design (明)" },
  {
    file: "cast-cue.png",
    caption: "Cast の幕間の演出5種類とこのブラウザでの選択 #1083",
  },
  {
    file: "cast-cue-motion.webp",
    caption: "Cast の全画面で A → B → C と切り替え、作品に戻る（動き）#1079",
  },
  {
    file: "cast-art-motion.webp",
    caption: "Cast の幕間で星群から等高線へ（動き）#1083",
  },
  {
    file: "grid-caption.png",
    caption: "作品一覧の左下の札とライブの印（案 A、暗） #990",
  },
  {
    file: "grid-caption-narrow.png",
    caption: "作品一覧の左下の札（案 A、390px、明） #990",
  },
  {
    file: "profile-look-wide.png",
    caption:
      "プロフィールの見た目の案 #492 (1280・明 — 作者の画面。A は上で直す / B は横に見本 / C は組み合わせから)",
  },
  {
    file: "profile-look-narrow.png",
    caption:
      "プロフィールの見た目の案 #492 (390・暗 — 読みにくい色で保存できない状態)",
  },
  {
    file: "design-menu.png",
    caption:
      "メニュー (見本帳・暗 ADR 0154) — 開閉はブラウザの popover。外枠は十字のない四辺で、HTML に描く項目と JS が組む項目が同じ形になる",
  },
  {
    file: "design-menu-motion.webp",
    caption:
      "メニューの開閉 (動き・1/5 の速さ ADR 0154) — 開閉ボタンの側 (右上) から線 → 面 → 文字で 200ms に現れ、閉じるときは全体を 200ms で薄く消す",
  },
  {
    file: "update-notice-editor.png",
    caption:
      "p5stage の更新の札 #854 — エディタの帯 (メニューの手前。押したときだけ読み直す)",
  },
  {
    file: "update-notice-sketch.png",
    caption: "p5stage の更新の札 #854 — 作品ページの帯 (明)",
  },
  {
    file: "hover-motion.webp",
    caption:
      "共通のホバー #795 — ボタン・タグの四隅の標線と、作品の白枠・札の反転",
  },
  {
    file: "likes.png",
    caption:
      "いいねした作品 (1280 — 本人にだけ見える一覧と、アカウントメニューの入口。Gist が消えた作品は印付きで並ぶ)",
  },
  { file: "explore.png", caption: "フィード /explore (1440)" },
  {
    file: "explore-narrow.png",
    caption:
      "フィード /explore (390 — ヘッダーのナビは帯の下の 2 段目で、「作品」に現在地の印 ADR 0155)",
  },
  {
    file: "site-header-narrow-light.png",
    caption:
      "サイトのヘッダー (390・明 — /explore/studios。ナビ「作品」「スタジオ」を 2 段目に等分し、「スタジオ」に現在地の印 ADR 0155)",
  },
  {
    file: "sketch-views.png",
    caption:
      "作品ページ (作者 — 自分にだけ見える閲覧数がドロワーの「作者にだけ見えます」に出る)",
  },
  {
    file: "live-editor-top.png",
    caption: "インスペクタの共有欄に表示するライブの印",
  },
  {
    file: "share-menu.png",
    caption:
      "エディタの「共有」— 公開範囲・URL・別の窓で見る・スタジオへ出す・ライブ・リアクションの受け付け (ADR 0110 決定 2)",
  },
  {
    file: "share-menu-page.png",
    caption:
      "作品ページの「共有」(作者) — 公開範囲・URL をコピー・派生を作る (ADR 0110 決定 2)",
  },
  {
    file: "share-menu-narrow.png",
    caption:
      "作品ページの「共有」(320・作者) — 帯の幅いっぱいに開く (ADR 0110 決定 2)",
  },
  { file: "live-card.png", caption: "ライブ — 一覧のカードの印 (検索)" },
  {
    file: "live-sketch-page.png",
    caption: "ライブ — 作品ページの帯の琥珀の印 (点滅する点と「ライブ」#466)",
  },
  {
    file: "live-shelf.png",
    caption: "ライブ — トップの「いま作っています」の棚 (ヒーローの直下)",
  },
  {
    file: "live-viewers-editor-top.png",
    caption: "インスペクタのライブ閲覧者数 (2 人が作品ページを開いている)",
  },
  {
    file: "live-viewers-sketch-page.png",
    caption:
      "ライブの閲覧者数 — 作品ページの帯の「ライブ」の印の中 (見ている本人を含めて 2)",
  },
  {
    file: "live-reactions-editor.png",
    caption:
      "ライブのリアクション — エディタ (操作列の受け付けのスイッチがオン。届いたリアクションが右端に送り主付きで出て消える)",
  },
  {
    file: "live-reactions-sketch-page.png",
    caption:
      "ライブのリアクション — 作品ページ (ログインした閲覧者の送るボタンと、届いたリアクション)",
  },
  {
    file: "card-hover.png",
    caption:
      "カードのホバー再生 — マウスを乗せた 1 枚だけが動く (撮ったときの見え方で縮めて、静止画と同じ範囲を見せる)",
  },
  {
    file: "card-hover-motion.webp",
    caption:
      "カードのホバー再生 (動き) — 静止画 → 乗せると実行に替わる → 外すと静止画へ戻る (種の作品は黒い四角を描くだけ。見るのは切り替えの境目。録画にマウスのカーソルは映らない)",
  },
  {
    file: "tag-chips.png",
    caption:
      "タグ別の一覧 — フィードと同じタグのチップの行。今のタグが塗られ、「すべて」でフィードへ戻る (U-4)",
  },
  {
    file: "sketch-page-own-narrow.png",
    caption:
      "作品ページ (320・作者本人 — 帯は 1 段で、題・作者は左下の札。いいねは「♡ 件数」、エディタで開くは「編集」に詰める #670 → #714)",
  },
  {
    file: "view-menu-narrow.png",
    caption:
      "狭い幅の「表示」(390 — コード・分ける・全画面を 1 つのメニューに。オンの項目に「オン」を添え、コードを隠している間の「分ける」は押せない #714 / ADR 0110 決定 5)",
  },
  {
    file: "sketch-page-narrow.png",
    caption:
      "作品ページ (390 — 帯は 1 段: 左にロゴ・いいね・動詞、右に情報・共有・表示・メニュー。題・作者・版のシークバーは左下の札 #714 / ADR 0110 決定 5)",
  },
  {
    file: "sketch-page-overlay.png",
    caption:
      "作品ページ — 重ね (コードを作品に重ね、文字の影で読ませる。コードがスクロール・選択を受ける #321 / ADR 0076)",
  },
  {
    file: "sketch-page-split.png",
    caption: "作品ページ — 分ける (1440 — コードを左・実行面を右 #321)",
  },
  {
    file: "sketch-page-split-narrow.png",
    caption: "作品ページ — 分ける (390 — 実行面の下にコードを積む #321)",
  },
  {
    file: "sketch-page-view-mode-motion.webp",
    caption:
      "作品ページの表示モード (動き) — 帯の「コード」で出す (重ね) → 「分ける」→ 「コード」で隠す と押す。スケッチは動いたまま (実行 iframe を付け替えない) #321 / #466",
  },
  {
    file: "sketch-page-scrub.png",
    caption:
      "作品ページの版のシークバー — 左下の札。右端が最新で、吹き出しにコピーを保存した時刻と SHA (#399 / #466)",
  },
  {
    file: "sketch-page-scrub-past.png",
    caption:
      "作品ページの版のシークバー — 過去の版へ動かした後。左上に過去の版の札と「最新へ」が出る。ページは遷移していない (#399 / #466)",
  },
  {
    file: "sketch-page-scrub-older.png",
    caption:
      "作品ページの版のシークバー — 左端まで動かすと、台帳に無い古い版を作者の Gist から左へ並べ足す。つまみは同じ版の上に残り、位置だけ右へずれる (#702 / ADR 0109 決定 6)",
  },
  {
    file: "sketch-page-scrub-gist.png",
    caption:
      "作品ページの版のシークバー — 伸ばした先の最古 (Gist だけにある版)。札は時刻をコミット時刻として「の版」と言い、見出しは「これより古い版はありません」(#702)",
  },
  {
    file: "sketch-page-cards-motion.webp",
    caption:
      "作品ページの札の出し入れ (動き) — 開いた直後は版と反応の札が出ていて、しばらく触らないと消える。作品の上でポインタを動かすと出る (#505)",
  },
  {
    file: "sketch-page-scrub-motion.webp",
    caption:
      "作品ページの版のシークバー (動き) — つまみを左へ引くとコードと実行が過去の版に入れ替わり、右へ戻すと最新に戻る。ページは遷移しない (#399)",
  },
  {
    file: "sketch-page-info.png",
    caption:
      "作品ページの「情報」(説明・タグ・データと、履歴・関連作品への入口 #712)",
  },
  {
    file: "sketch-page-drawer.png",
    caption: "作品ページ — 「情報」から開く右のドロワー「関連作品」#712",
  },
  {
    file: "sketch-page-more.png",
    caption:
      "作品ページ — 右端のメニュー (トップ・ソースコード・利用規約・プライバシー・稼働状況・明暗・ログイン。JS 無しでも開く — ADR 0099 決定 5)",
  },
  {
    file: "sketch-page-info-narrow.png",
    caption: "作品ページの「情報」(390 — 帯の幅いっぱいに開く #712)",
  },
  {
    file: "sketch-page-drawer-motion.webp",
    caption:
      "作品ページの「情報」と「関連作品」(動き) — 情報を開いて Escape で閉じ、もう一度開いて関連作品のドロワーへ進み「閉じる」で閉じる #712",
  },
  {
    file: "bar-transition-motion.webp",
    caption:
      "エディタ ⇄ 作品ページ (動き) — 「‹ 作品ページへ」で移り、「エディタで開く」で戻る。帯の右の群と実行面は留まり、出口・名札・保存の状態だけが入れ替わる (ADR 0099 決定 2・7)",
  },
  {
    file: "menu-appear-motion.webp",
    caption:
      "メニューの出現 (動き) — 右上から十字なしで線 → 面 → 文字の順に開く。開き切った後も開く途中も、その姿から薄く消える (ADR 0154)",
  },
  {
    file: "dialog-appear-motion.webp",
    caption:
      "ダイアログの出現 (動き) — ログインの同意。十字 → 線 → 地 → 中身が項目ごとにずれて出る。通常の出現の半分の長さ (#471)。閉じるのは即時 (#416)",
  },
  {
    file: "page-transition-motion.webp",
    caption:
      "ページ遷移 (動き) — トップ → 作品の一覧 → トップ。ヘッダーは留まり、本文だけがクロスフェードで入れ替わる (#599 / ADR 0095)",
  },
  {
    file: "grid.png",
    caption:
      "作品の一覧 (1440 — 大きさは初期値の小。正方形のタイルを間 2px で並べ、交点には印を置かない #1033)",
  },
  {
    file: "grid-hover.png",
    caption:
      "作品の一覧 — 乗せた作品の内側に白枠を出し、左下の題を反転する (作者のページなので作者は出さない #417)",
  },
  {
    file: "grid-large.png",
    caption: "作品の一覧 — 大きさを大にしたところ (右上の切り替え #417)",
  },
  {
    file: "grid-narrow.png",
    caption: "作品の一覧 (390 — 小で 2 列 #417)",
  },
  {
    file: "grid-light.png",
    caption:
      "作品の一覧 (ライト — 交点の十字と縁取りを外し、作品の色を保つ #1033)",
  },
  {
    file: "grid-hover-motion.webp",
    caption:
      "作品の白枠 (動き・1/5 の速さ) — 入った点から両方向に伸び、隣の作品では新しい位置から始まる #1033",
  },
  {
    file: "confirm-danger.png",
    caption:
      "取り消せない操作の確認 (エディタのファイルの削除) — 墨の枠と十字、右寄せの [やめる][削除する]。危険な答えは珊瑚の枠と文字で塗らない。最初のフォーカスは「やめる」 #471",
  },
  {
    file: "confirm-narrow.png",
    caption:
      "確認の問い (390 — 作品の削除。狭い画面でも答えは縦に積まず右寄せ #471)",
  },
  {
    file: "confirm-motion.webp",
    caption:
      "確認の問いの出現 (動き) — 十字 → 線 → 中身を通常の出現の半分の長さで。「やめる」で即座に閉じ、もう一度開いて「削除する」でファイルが消える #471",
  },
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
      "スタジオの設定の「コレクションの並び」(上へ / 下へで入れ替えてから「並びを保存」で 1 回で送る #397)",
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
    file: "studio-roster-class.png",
    caption:
      "40 人の授業の名簿 (主催 — 先頭の 10 人と「ほか 30 人」に畳む。長い名前は名前の側だけを省略して @login は切らない。名乗っていない人に印 #578)",
  },
  {
    file: "studio-entry.png",
    caption:
      "コレクションのページの「作品を出す」(メンバー — エディタと同じ部品のダイアログで、保存済みの自分の作品を選ぶ。出した作品には「出しています」を添える #207 / #397)",
  },
  {
    file: "fork-dialog-license.png",
    caption:
      "派生の作成 — 作品名と公開範囲を選び、保存先とライセンスを確認する (#975)",
  },
  {
    file: "fork-visibility-motion.webp",
    caption:
      "派生の作成 (390) — 限定公開の作品から公開を選んだときだけ注意を出す (#975)",
  },
  {
    file: "sketch-license-badge.png",
    caption:
      "作品ページの「情報」 — ライセンスは CC BY 4.0 (ライト・本文へのリンク #466 / #630)",
  },
  {
    file: "sketch-license-badge-dark.png",
    caption: "作品ページの「情報」 — ライセンス (ダーク)",
  },
  {
    file: "stalled-banner.png",
    caption: "エディタ — 作品が無限ループで止まらなくなったことの帯 (#586)",
  },
  {
    file: "stalled-banner-narrow-light.png",
    caption: "同じ帯 (375・ライト)",
  },
  {
    file: "reopen-failed-banner.png",
    caption: "エディタ — 開き直しても、ほかのタブが残っていて動かないときの帯",
  },
  {
    file: "reopen-wait-narrow.png",
    caption: "「開き直す」を押した後に待つページ (375)",
  },
  {
    file: "other-tab-banner.png",
    caption: "エディタ — 同じ作品を別のタブでも開いていることの帯 (#737)",
  },
  {
    file: "other-tab-banner-narrow-light.png",
    caption: "別のタブの帯 (375・ライト)",
  },
  {
    file: "draft-restored-discard.png",
    caption:
      "エディタ — 保存前の下書きを戻した知らせに「捨てて新しく始める」を添える (ADR 0115 #751)",
  },
  {
    file: "unsaved-info-discard.png",
    caption:
      "エディタ — 保存前の「情報」の「この下書きを捨てる」(ADR 0115 #751)",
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
    file: "home-light.png",
    caption: "トップ (ライト — 端末が明るい配色なら明の値で描く #482)",
  },
  {
    file: "sketch-page-light.png",
    caption: "作品ページ (ライト #482)",
  },
  {
    file: "scheme-switch.png",
    caption:
      "フッターの明暗の 3 択 (端末に従う / ライト / ダーク。今の選択を塗る #484)",
  },
  {
    file: "editor-light.png",
    caption: "エディタ (ライト — 既定テーマは紙の札と、紙の札の構文色 #482)",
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

type ShotFile = (typeof SHOTS)[number]["file"];

/** 明暗などを組み立てる名前も含め、PR の掲載一覧にない撮影名を型検査で検出する。 */
function shotPath(file: ShotFile): string {
  return `${OUT}/${file}`;
}

/** 種として置いてある公開作品 (e2e/seed.sql)。 */
const SEED_AUTHOR = "e2e-author";
const SEED_SKETCH = "E2EPublicSketch0";
/** 種の、他人の公開作品 (#289)。 */
const FOREIGN_SKETCH = "E2EForeignSkt001";

/**
 * 動きが落ち着くのを待つ。
 *
 * スケッチは描き続けるので**完全に止まることは無い**。ここで待つのは
 * 「パネルが出入りするアニメーション」の方で、着いた後の描画の揺れは証跡として
 * 問題ない。
 *
 * `ignore` は待たない動きの持ち主 (CSS セレクタ)。動き終わると消える要素
 * (届いたリアクションの吹き出し — `animationend` で外れる) を待つと、撮りたい姿が
 * 消えてから撮ることになる (#514)。点滅と同じく待つ対象から外す。
 */
async function settle(
  page: Page,
  { ignore }: { readonly ignore?: string } = {}
): Promise<void> {
  await page.waitForTimeout(600);
  // 出現の動き (#416) は 880ms から項目の数だけ延びる (ダイアログはその半分 — #471)。開いた直後に撮ると途中の姿が
  // 写るので、有限の動きが終わるまで待つ (点滅のような終わらない動きは待たない)。
  // 撮ることが本題なので、待ち切れなくても撮って進む。
  await page
    .waitForFunction(
      (ignoreSelector) =>
        document.getAnimations().every((animation) => {
          if (animation.playState !== "running") return true;
          if (animation.effect?.getComputedTiming().endTime === Infinity) {
            return true;
          }
          const target =
            animation.effect instanceof KeyframeEffect
              ? animation.effect.target
              : null;
          if (ignoreSelector === null || target === null) return false;
          // 書き損じたセレクタで投げると、下の catch に呑まれて待たずに撮ることになる。
          // 投げずに「外さない」(待つ) 側へ倒す。
          try {
            return target.matches(ignoreSelector);
          } catch {
            return false;
          }
        }),
      ignore ?? null,
      { timeout: 5000 }
    )
    .catch(() => undefined);
}

/**
 * 作品ページの版と反応の札を出したまま撮る (#505)。札は手を動かした時だけ出て、
 * しばらくで消えるので、出してからポインタを札に乗せておく (乗っている間は消えない)。
 */
async function holdSketchCards(page: Page): Promise<void> {
  await wakeSketchCards(page);
  await page.locator("#sketch-scrub").hover({ position: { x: 8, y: 8 } });
}

/** 動きの証跡を録る画面の大きさ。録画もこの大きさで撮り、切り出しの座標をそろえる。 */
const MOTION_VIEWPORT = { width: 1280, height: 800 } as const;
/** 動きの証跡のコマ数と幅の上限 (gyazo-capture の目安: 幅 720 / 15fps)。 */
const MOTION_FPS = 15;
const MOTION_MAX_WIDTH = 720;
/**
 * 動きの証跡の大きさの目安。Gyazo の上限より先に GitHub の camo が詰まる
 * (5MB 超で 404、その手前でも途中で切られる)。超えたら可逆の枠内で丸め直す。
 */
const MOTION_MAX_BYTES = 4 * 1024 * 1024;
/** 切り出す範囲の、対象の周りの余白 (px)。 */
const MOTION_PADDING = 16;

function hasCommand(name: string): boolean {
  return spawnSync(name, ["-h"], { stdio: "ignore" }).error === undefined;
}

function run(command: string, args: readonly string[]): void {
  const result = spawnSync(command, args, {
    stdio: ["ignore", "ignore", "pipe"],
  });
  if (result.status !== 0) {
    throw new Error(
      `${command} が失敗しました (${result.status}): ${result.stderr?.toString() ?? ""}`
    );
  }
}

/**
 * 録画を閉じて、アニメーション WebP として `OUT` へ書く。
 *
 * - `from` … 録画の頭からの秒数。ここから後ろだけを使う (読み込みを映さない)
 * - `clip` … 切り出す範囲 (CSS px。録画とビューポートの大きさをそろえて 1:1)
 *
 * **WebP は可逆で束ねる** (`img2webp` の既定)。`-mixed` / `-lossy` は使わない —
 * 非可逆の段差は描画の不具合と見分けがつかない。大きすぎるときだけ
 * `-near_lossless` (可逆の枠内での丸め) でやり直す。
 *
 * `ffmpeg` か `img2webp` が無ければ注記を残して作らない。CI はファイルの有無で
 * 検出するので、静止画だけが貼られる。
 */
async function saveMotion(
  page: Page,
  testInfo: TestInfo,
  {
    file,
    from,
    clip,
  }: {
    file: ShotFile;
    from: number;
    clip: { x: number; y: number; width: number; height: number };
  }
): Promise<void> {
  const video = page.video();
  if (video === null) {
    throw new Error("録画が有効になっていません (コンテキストの recordVideo)");
  }
  const viewport = page.viewportSize() ?? MOTION_VIEWPORT;
  // 録画はページを閉じるまで書き終わらない。
  await page.close();
  const webm = testInfo.outputPath("motion.webm");
  await video.saveAs(webm);

  const missing = ["ffmpeg", "img2webp"].filter((name) => !hasCommand(name));
  if (missing.length > 0) {
    const description = `${file} は作りません (${missing.join(" と ")} が見つからない)`;
    testInfo.annotations.push({ type: "notice", description });
    console.warn(`::notice::${description}`);
    return;
  }

  const left = Math.max(0, Math.floor(clip.x - MOTION_PADDING));
  const top = Math.max(0, Math.floor(clip.y - MOTION_PADDING));
  const width =
    Math.min(viewport.width, Math.ceil(clip.x + clip.width + MOTION_PADDING)) -
    left;
  const height =
    Math.min(
      viewport.height,
      Math.ceil(clip.y + clip.height + MOTION_PADDING)
    ) - top;
  const frames = testInfo.outputPath("frames");
  mkdirSync(frames, { recursive: true });
  run("ffmpeg", [
    "-y",
    "-loglevel",
    "error",
    "-ss",
    from.toFixed(2),
    "-i",
    webm,
    "-vf",
    [
      `crop=${width}:${height}:${left}:${top}`,
      `fps=${MOTION_FPS}`,
      `scale='min(${MOTION_MAX_WIDTH},iw)':-2:flags=lanczos`,
    ].join(","),
    `${frames}/f.%04d.png`,
  ]);
  const pngs = readdirSync(frames)
    .filter((name) => name.endsWith(".png"))
    .sort()
    .map((name) => `${frames}/${name}`);
  if (pngs.length < 2) {
    throw new Error(
      `${file}: 録画からコマが取れませんでした (${pngs.length} 枚)`
    );
  }

  const out = shotPath(file);
  const delay = String(Math.round(1000 / MOTION_FPS));
  run("img2webp", ["-loop", "0", "-d", delay, ...pngs, "-o", out]);
  if (statSync(out).size > MOTION_MAX_BYTES) {
    run("img2webp", [
      "-loop",
      "0",
      "-near_lossless",
      "60",
      "-d",
      delay,
      ...pngs,
      "-o",
      out,
    ]);
  }
  const size = statSync(out).size;
  if (size > MOTION_MAX_BYTES) {
    console.warn(
      `::warning::${file} が ${size} バイトあり、PR で途中までしか見えないことがあります (場面を短くするか、切り出す範囲を狭める)`
    );
  }
}

test.describe("画面の証跡 @shots", () => {
  test.beforeAll(() => {
    mkdirSync(OUT, { recursive: true });
    // 撮る前に書く。**撮れなかった画面があっても対応表は残す** — CI 側は
    // ファイルの有無で検出するので、欠けた分は黙って落ちる。
    writeFileSync(`${OUT}/manifest.json`, JSON.stringify(SHOTS, null, 2));
  });

  test("資料の検索と固定 @shots", async ({ browser }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      await openEditor(page);
      // 既定の動く作品を保ち、先頭に出力を追加する。
      await page.locator("#editor .view-lines").click();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.insertText(
        'console.error("ReferenceError: angle is not defined"); console.log("frame 1");\n'
      );
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect(page.locator(".console-latest")).toHaveText("frame 1");
      const input = await page.evaluateHandle(
        () => document.activeElement as HTMLElement
      );
      const from = (Date.now() - startedAt) / 1000;
      await page.locator("#reference-open").click();
      await expect(page.locator("#reference-description")).toContainText(
        "Creates a canvas"
      );
      await page
        .locator("#reference-query")
        .pressSequentially("sin", { delay: 240 });
      await page.locator("#reference-pin").click();
      await page.waitForTimeout(550);
      await input.evaluate((el) => el.focus());
      await page.keyboard.press("ArrowUp");
      await page.waitForTimeout(900);
      await page.screenshot({ path: shotPath("editor-reference.png") });
      await page.locator("#inspect-open").click();
      await page.waitForTimeout(650);
      await saveMotion(page, testInfo, {
        file: "editor-reference-motion.webp",
        from,
        clip: { x: 0, y: 0, ...MOTION_VIEWPORT },
      });
    } finally {
      await context.close();
    }
  });
  test("狭幅で固定した資料 @shots", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "light" });
    await openEditor(page);
    await page.locator("#inspect-close").click();
    await replaceEditorContent(
      page,
      'console.error("ReferenceError: angle is not defined");\nconsole.log("frame 240");'
    );
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(page.locator(".console-latest")).toHaveText("frame 240");
    await page.locator("#reference-open").click();
    await page.locator("#reference-query").fill("circle");
    await expect(page.locator("#reference-description")).toContainText(
      "Draws a circle"
    );
    await page.locator("#reference-pin").click();
    await settle(page);
    await page.screenshot({ path: shotPath("editor-reference-mobile.png") });
  });
  test("右下の出力 @shots", async ({ browser }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      await openEditor(page);
      await replaceEditorContent(
        page,
        'console.error("ReferenceError: angle is not defined");\nfor(let i=1; i<=240; i++) console.log("frame", i);'
      );
      const from = (Date.now() - startedAt) / 1000;
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect(page.locator(".console-latest")).toHaveText("frame 240");
      await page.waitForTimeout(900);
      await page.locator(".console-panel-toggle").click();
      await page.waitForTimeout(850);
      await page.locator(".console-history").press("Home");
      await page.waitForTimeout(1000);
      await page.locator(".console-panel-clear").click();
      await page.waitForTimeout(600);
      await saveMotion(page, testInfo, {
        file: "editor-output-motion.webp",
        from,
        clip: { x: 0, y: 0, ...MOTION_VIEWPORT },
      });
    } finally {
      await context.close();
    }
  });
  test("狭幅の出力 @shots", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openEditor(page);
    await replaceEditorContent(
      page,
      'console.error("ReferenceError: angle is not defined");\nconsole.log("frame 240");'
    );
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(page.locator(".console-latest")).toHaveText("frame 240");
    await settle(page);
    await page.screenshot({ path: shotPath("editor-output.png") });
  });

  test("打鍵中の資料 @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/design#editor-tools-h");
    const desk = page.locator("#editor-tools-specimen");
    await desk.locator("textarea").press("ArrowDown");
    await expect(desk).toHaveAttribute("data-bar-quiet", "true");
    await settle(page);
    await desk.screenshot({ path: shotPath("quiet-reference.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "light" });
    await settle(page);
    await desk.screenshot({ path: shotPath("quiet-reference-narrow.png") });
  });

  test("エディタまわり @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    // 何もしない画面より、ファイルが増えて名前が付いた画面の方が実態に近い。
    await addFile(page, "helper.js");
    await fileTab(page, "sketch.js").click();
    await setProjectName(page, "tidal-glow-z2w");
    await page.locator("#inspect-close").focus();
    await settle(page);
    await page.screenshot({ path: shotPath("editor.png") });

    // 上端の帯 (ロゴ・実行・作品名・プロフィール) と、その下のファイルのタブ。**意匠の差は
    // ここに出る**が、1280 幅のままでは 2px の違いが読めないので切り出す。
    await page.screenshot({
      path: shotPath("editor-top.png"),
      clip: { x: 0, y: 0, width: 1280, height: 76 },
    });

    // 書いている間は帯の地が透ける (#622 / ADR 0097 決定 2)。打った直後の画面全体。
    await page.locator("#editor .view-lines").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" // e2e");
    await expect(page.locator(".editor-bar")).toHaveCSS(
      "background-color",
      "rgba(0, 0, 0, 0)"
    );
    await settle(page);
    await page.screenshot({ path: shotPath("editor-bar-quiet.png") });
    await page.mouse.move(640, 20);
    await expect(page.locator(".editor-bar")).toHaveCSS(
      "background-color",
      "rgb(11, 11, 12)"
    );

    // 保存前の「情報」には、保存の案内と一緒に下書きを捨てる操作が並ぶ (ADR 0115 決定 4)。
    await openInfoPanel(page);
    await settle(page);
    await page.screenshot({ path: shotPath("unsaved-info-discard.png") });
    await page.keyboard.press("Escape");

    await openAccountMenu(page);
    await settle(page);
    await page.screenshot({ path: shotPath("account-menu.png") });

    await openSettings(page);
    await settle(page);
    await page.screenshot({ path: shotPath("settings.png") });
  });

  test("ユーザーページ @shots", async ({ page }) => {
    // GitHub のプロフィールに倣った 2 カラムと、狭い画面での積み方を見る。
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/@${SEED_AUTHOR}`);
    await expect(page.locator(".activity .timeline")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("user.png") });

    await page.setViewportSize({ width: 390, height: 844 });
    await settle(page);
    await page.screenshot({
      path: shotPath("user-narrow.png"),
      fullPage: true,
    });
  });

  test("作品ページの上端 (320・作者本人) @shots", async ({ page }) => {
    await openEditor(page);
    await login(page);
    await typeIntoEditor(
      page,
      "function setup(){ createCanvas(80,80); background(30); noLoop(); }"
    );
    const id = await saveNewSketch(page, "水面のドローイング", "public");
    await page.goto(`/@${FAKE_VIEWER.login}/${id}`);
    await expect(page.locator("#sketch-edit-link")).toBeVisible();
    await openShareMenu(page);
    await expect(page.locator("#share-visibility-public")).toBeVisible();
    await settle(page);
    await page.screenshot({
      path: shotPath("share-menu-page.png"),
      clip: { x: 1280 - 560, y: 0, width: 560, height: 300 },
    });
    await page.keyboard.press("Escape");
    await expect(page.locator("#share-menu")).toBeHidden();
    await page.setViewportSize({ width: 320, height: 568 });
    await settle(page);
    // 帯 (上端) と左下の名札の両方が入るよう、画面全体を撮る (#714)。
    await page.screenshot({ path: shotPath("sketch-page-own-narrow.png") });
    await openShareMenu(page);
    await settle(page);
    await page.screenshot({
      path: shotPath("share-menu-narrow.png"),
      clip: { x: 0, y: 0, width: 320, height: 360 },
    });
  });

  test("作品ページ @shots", async ({ page }) => {
    // 作品を全面に描き、上端の帯・左下の版の札・右下の反応を載せる (#466 / ADR 0079)。
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/@${SEED_AUTHOR}/${SEED_SKETCH}`);
    // 実行 iframe が着くまで待つ (空の枠を撮っても何も分からない)。
    await expect(page.locator("#stage iframe")).toBeVisible();
    await holdSketchCards(page);
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page.png") });

    // 帯の「情報」と、そこから開く右のドロワー (関連作品)。
    await openInfoPanel(page);
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-info.png") });
    await page.keyboard.press("Escape");
    await openSideDrawer(page, "related");
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-drawer.png") });
    await page.keyboard.press("Escape");

    // 右端のメニュー (サイトの道・明暗・アカウント — ADR 0099 決定 5)。
    await page.locator("#account-menu-toggle").click();
    await expect(page.locator("#account-menu")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-more.png") });
    await page.keyboard.press("Escape");

    // 表示モード (#321 → ADR 0079 → ADR 0099 決定 4)。コードを出す (重ね) と 分ける。
    await page.locator("#view-code").click();
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-overlay.png") });
    await page.locator("#view-split").click();
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-split.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-split-narrow.png") });

    // 狭い画面では表示モードが「表示」のメニューになる (#714 / ADR 0110 決定 5)。コードを
    // 隠して既定の形に戻し、帯は 1 段・題は左下の札。
    await page.locator("#view-menu-toggle").click();
    await expect(page.locator("#view-menu")).toBeVisible();
    await page.locator("#view-menu-code").click();
    await expect(page.locator("#view-menu")).toBeHidden();
    await page.locator("#view-menu-toggle").click();
    await expect(page.locator("#view-menu-split")).toHaveAttribute(
      "aria-disabled",
      "true"
    );
    await settle(page);
    await page.screenshot({ path: shotPath("view-menu-narrow.png") });
    await page.keyboard.press("Escape");
    await expect(page.locator("#view-menu")).toBeHidden();
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-narrow.png") });
    await openInfoPanel(page);
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-info-narrow.png") });
  });

  test("ライト @shots", async ({ page }) => {
    // 明暗 (#482 / ADR 0070)。端末が明るい配色なら、選んでいなくても明の値で描く。
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator("#hero-stage")).toHaveAttribute(
      "data-state",
      "running"
    );
    await settle(page);
    await page.screenshot({ path: shotPath("home-light.png"), fullPage: true });

    // 明暗の 3 択 (#484)。フッターだけを切り出す。
    await expect(
      page.getByRole("group", { name: "明暗" }).getByRole("button", {
        name: "端末に従う",
      })
    ).toHaveAttribute("aria-pressed", "true");
    await page.locator(".site-footer").screenshot({
      path: shotPath("scheme-switch.png"),
    });

    await page.goto(`/@${SEED_AUTHOR}/${SEED_SKETCH}`);
    await expect(page.locator("#stage iframe")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-light.png") });

    // エディタ。既定テーマは紙の札と、紙の札の構文色で作品に重ねる。
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await settle(page);
    await page.screenshot({ path: shotPath("editor-light.png") });
  });

  test("作品ページの版のシークバー @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/@${SEED_AUTHOR}/${SEED_SKETCH}`);
    await expect(page.locator("#stage iframe")).toBeVisible();
    await expect(page.locator("#sketch-scrub")).toBeVisible();
    await holdSketchCards(page);
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-scrub.png") });

    await page.locator(".sketch-scrub-range").focus();
    await page.keyboard.press("Home");
    await expect(page.locator("#sketch-past")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-scrub-past.png") });
  });

  test("作品ページの版のシークバー (左端の先) @shots", async ({
    page,
    request,
  }) => {
    const code = (marker: string, shade: number) =>
      `function setup(){ createCanvas(400,400); background(${shade}); fill(255); textSize(48); text('${marker}', 40, 200); noLoop(); }`;
    // p5stage で 2 版保存した作品の Gist に、台帳に無いもっと古い版を 2 つ積む。
    await openEditor(page);
    await login(page);
    await typeIntoEditor(page, code("v3", 90));
    const id = await saveNewSketch(page, "古い版をたどる作品", "public");
    await typeIntoEditor(page, code("v4", 120));
    await saveAgain(page);
    await waitForSeal(page, id);
    await addOlderGistRevisions(request, await openSketchGistId(page), [
      code("v1", 30),
      code("v2", 60),
    ]);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/@${FAKE_VIEWER.login}/${id}`);
    await expect(page.locator("#sketch-scrub")).toBeVisible();
    const range = page.locator(".sketch-scrub-range");
    const before = Number(await range.getAttribute("max"));
    await range.focus();
    await page.keyboard.press("Home");
    await expect(range).toHaveAttribute("max", String(before + 2));
    await holdSketchCards(page);
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-scrub-older.png") });

    await range.focus();
    await page.keyboard.press("Home");
    await expect(page.locator(".sketch-past-source")).toHaveText("の版");
    await expect(page.locator(".sketch-scrub-caption")).toHaveText(
      "これより古い版はありません"
    );
    await holdSketchCards(page);
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-scrub-gist.png") });
  });

  test("トップ @shots", async ({ page }) => {
    // トップ (#204 / #453)。ヒーローから最後の帯まで 1 枚で見たいので、ページ全体を撮る。
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(
      page.locator("#site-account[data-ready='true']")
    ).toBeAttached();
    // 見本が動き出すまで待つ (コードだけの枠を撮っても、動く姿が分からない)。
    await expect(page.locator("#hero-stage")).toHaveAttribute(
      "data-state",
      "running"
    );
    await settle(page);
    await page.screenshot({ path: shotPath("home.png"), fullPage: true });

    // 狭めると見本は画面の下へ押し出される。枠の大きさが変わるので描き直しを待つ。
    await page.setViewportSize({ width: 390, height: 844 });
    await settle(page);
    await page.screenshot({
      path: shotPath("home-narrow.png"),
      fullPage: true,
    });
  });

  test("派生の棚 @shots", async ({ page }) => {
    // 元の作品と派生の組 (#454)。全体の写しでは小さいので、棚だけを切り出す。
    const shelf = page.locator("section.derivative-shelf");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(shelf).toBeVisible();
    await shelf.scrollIntoViewIfNeeded();
    await settle(page);
    await shelf.screenshot({ path: shotPath("home-derivatives.png") });

    await page.emulateMedia({ colorScheme: "light" });
    await settle(page);
    await shelf.screenshot({ path: shotPath("home-derivatives-light.png") });

    await page.emulateMedia({ colorScheme: "dark" });
    await page.setViewportSize({ width: 390, height: 844 });
    await settle(page);
    await shelf.screenshot({ path: shotPath("home-derivatives-narrow.png") });
  });

  test("フィード @shots", async ({ page }) => {
    // 広い画面で何列並ぶか、狭い画面でヘッダーがどう折り返すかを見る (#163 / #204)。
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/explore");
    await expect(
      page.locator("#site-account[data-ready='true']")
    ).toBeAttached();
    await settle(page);
    await page.screenshot({ path: shotPath("explore.png") });

    await page.setViewportSize({ width: 390, height: 844 });
    await settle(page);
    await page.screenshot({ path: shotPath("explore-narrow.png") });

    // 狭い幅のナビの 2 段目 (ADR 0155) を、明るい面で帯だけ切り出す。
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/explore/studios");
    await expect(
      page.locator("#site-account[data-ready='true']")
    ).toBeAttached();
    await settle(page);
    await page
      .locator("header.site-header")
      .screenshot({ path: shotPath("site-header-narrow-light.png") });
  });

  test("作品の一覧の並び @shots", async ({ page }) => {
    const sizes = await openGrid(page);
    await settle(page);
    await page.screenshot({ path: shotPath("grid.png") });

    const card = await hoverGridCard(page);
    await settle(page);
    const box = (await card.boundingBox())!;
    await page.screenshot({
      path: shotPath("grid-hover.png"),
      clip: {
        x: Math.max(0, box.x - box.width),
        y: Math.max(0, box.y - 40),
        width: box.width * 3,
        height: box.height + 80,
      },
    });
    await page.mouse.move(0, 0);

    await sizes.getByRole("button", { name: "大", exact: true }).click();
    await settle(page);
    await page.screenshot({ path: shotPath("grid-large.png") });

    await sizes.getByRole("button", { name: "小", exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await settle(page);
    await page.screenshot({ path: shotPath("grid-narrow.png") });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "light" });
    await settle(page);
    await page.screenshot({ path: shotPath("grid-light.png") });
  });

  test("カードのホバー再生 @shots", async ({ page }) => {
    // 種の作品は 800x600 の文書で撮ったことにしてある (e2e/seed.sql)。カードの枠に
    // canvas が収まって見えるか、静止画との境目が無いかを見る (U-3 / ADR 0040)。
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/@${SEED_AUTHOR}`);
    const card = page.locator(`a.card[data-play-sketch='${SEED_SKETCH}']`);
    await card.hover();
    await expect(card).toHaveAttribute("data-play", "playing");
    await settle(page);
    await page.screenshot({ path: shotPath("card-hover.png") });
  });

  test("タグのチップ @shots", async ({ page }) => {
    // フィード (19・20) にも同じ行が出る。ここではタグを選んだ側の見え方を撮る。
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/tags/${encodeURIComponent("e2e-群れのタグ")}`);
    await expect(
      page.locator("#site-account[data-ready='true']")
    ).toBeAttached();
    await settle(page);
    await page.screenshot({ path: shotPath("tag-chips.png") });
  });

  test("管理画面 @shots", async ({ page }) => {
    // 数字が 0 ばかりの画面では表の濃淡が読めないので、1 つ保存してから撮る。
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await login(page);
    await saveNewSketch(page, "tidal-glow-z2w", "public");
    await page.request.get("/__scheduled");
    await page.goto("/admin");
    await expect(page.locator("#activity")).toBeVisible();
    await settle(page);
    // 1 画面に収まることが見どころなので、ページ全体ではなく画面の分だけ撮る。
    await page.screenshot({ path: shotPath("admin.png") });

    await page.setViewportSize({ width: 390, height: 844 });
    await settle(page);
    await page.screenshot({
      path: shotPath("admin-narrow.png"),
      fullPage: true,
    });
  });

  test("404 ページ @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/no-such-page");
    await expect(page.locator(".stage[data-ready]")).toBeAttached();
    // 点は散った位置から「404」の形へ集まってくるので、揃うまで待つ。
    await page.waitForTimeout(2000);
    await page.screenshot({ path: shotPath("not-found.png") });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(2000);
    await page.screenshot({
      path: shotPath("not-found-narrow.png"),
      fullPage: true,
    });
  });

  test("研究用の統計の節 @shots", async ({ page }) => {
    // 案 B (#827) の本実装 (#853)。節だけを切り出し、止める前と後を撮る。
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/privacy#research-stats");
    const section = page.locator("#research-stats");
    const stop = page.locator("#research-stats-stop");
    await expect(stop).toBeVisible();
    // 要素の撮影では貼り付くヘッダーが途中に写るので、頭に戻してページ全体から切り出す。
    const shoot = async (file: ShotFile) => {
      await page.evaluate(() => window.scrollTo(0, 0));
      await settle(page);
      const box = await section.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return {
          x: rect.left + window.scrollX,
          y: rect.top + window.scrollY,
          width: rect.width,
          height: rect.height,
        };
      });
      await page.screenshot({
        path: shotPath(file),
        fullPage: true,
        clip: box,
      });
    };
    await shoot("privacy-research-stats.png");

    await stop.click();
    await expect(page.locator("#research-stats-resume")).toBeVisible();
    await page.emulateMedia({ colorScheme: "dark" });
    await shoot("privacy-research-stats-off.png");
  });

  test("運営への支援のページ @shots", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/sponsor");
    await expect(page.locator("main#sponsor")).toBeVisible();
    await settle(page);
    await page.screenshot({
      path: shotPath("sponsor-narrow.png"),
      fullPage: true,
    });
  });

  test("見本帳 @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/design");
    await expect(page.locator("#design-frame svg.frame")).toBeAttached();
    await page.locator("#components .button-primary").hover();
    await settle(page);
    await page.screenshot({
      path: shotPath("design-dark.png"),
      fullPage: true,
    });

    await page.emulateMedia({ colorScheme: "light" });
    await settle(page);
    await page.screenshot({
      path: shotPath("design-light.png"),
      fullPage: true,
    });
  });

  test("Cast の出力窓の合図 @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1200 });
    await page.goto("/design#trial-cast-cue");
    await settle(page);
    const trial = page.locator("#trial-cast-cue");
    await trial.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await trial.screenshot({ path: shotPath("cast-cue.png") });
  });

  for (const [start, file, intervals] of [
    ["A", "cast-cue-motion.webp", [2600, 4800, 2500]],
    ["D", "cast-art-motion.webp", [3500, 3500]],
  ] as const) {
    test(`Cast の出力窓の合図 (${start} からの動き) @shots`, async ({
      browser,
    }, testInfo) => {
      test.setTimeout(60_000);
      const size =
        start === "D"
          ? { width: 384, height: 216 }
          : { width: 480, height: 270 };
      const context = await browser.newContext({
        baseURL: WEB_ORIGIN,
        viewport: size,
        recordVideo: { dir: testInfo.outputPath("video"), size },
      });
      try {
        const page = await context.newPage();
        const startedAt = Date.now();
        await page.goto("/design#trial-cast-cue");
        await page
          .locator(`#trial-cast-cue [data-option=${start}] button`)
          .click();
        await expect(page.locator("[data-screen]:fullscreen")).toBeVisible();
        const from = (Date.now() - startedAt) / 1000;
        for (const [index, ms] of intervals.entries()) {
          if (index > 0) await page.keyboard.press("ArrowRight");
          await page.waitForTimeout(ms);
        }
        if (start === "A") {
          await page.keyboard.press("Space");
          await page.waitForTimeout(1600);
        }
        await saveMotion(page, testInfo, {
          file,
          from,
          clip: { x: 0, y: 0, ...size },
        });
      } finally {
        await context.close();
      }
    });
  }

  test("作品一覧の左下の札 @shots", async ({ page }) => {
    await page.goto("/design#sketch-grid-h");
    const sample = page.locator("#sketch-grid-specimen");
    for (const [width, colorScheme, file] of [
      [1280, "dark", "grid-caption.png"],
      [390, "light", "grid-caption-narrow.png"],
    ] as const) {
      await page.setViewportSize({ width, height: 1000 });
      await page.emulateMedia({ colorScheme });
      await sample.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await settle(page);
      await sample.screenshot({ path: shotPath(file) });
    }
  });

  test("プロフィールの見た目の案 @shots", async ({ page }) => {
    const trial = page.locator("#trial-profile-look");
    // 縦に長いので、上に留まるヘッダーが途中に写らない高さで撮る。
    await page.setViewportSize({ width: 1280, height: 4000 });
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/design");
    await expect(trial.locator('[data-part="headline"]').first()).toBeVisible();
    await settle(page);
    await trial.screenshot({ path: shotPath("profile-look-wide.png") });

    await page.setViewportSize({ width: 390, height: 5600 });
    await page.emulateMedia({ colorScheme: "dark" });
    await trial.locator('[data-option="A"] [data-edit="fg"]').click();
    await trial.locator('[data-option="C"] summary').click();
    for (const field of await trial.locator('[data-color="dark.fg"]').all()) {
      await field.fill("#7a5a48");
    }
    await settle(page);
    await trial.screenshot({ path: shotPath("profile-look-narrow.png") });
  });

  test("メニュー @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/design#menu-h");
    await settle(page);
    const specimen = page.locator("#design-menu");
    const panel = await openDesignMenu(page);
    // 見本の帯と、開いたパネルがまるごと入る範囲。
    const [a, b] = await Promise.all([
      specimen.boundingBox(),
      panel.boundingBox(),
    ]);
    const x = Math.max(0, Math.min(a!.x, b!.x) - 16);
    const y = Math.max(0, a!.y - 16);
    const right = Math.min(
      page.viewportSize()!.width,
      Math.max(a!.x + a!.width, b!.x + b!.width) + 16
    );
    const bottom = Math.max(a!.y + a!.height, b!.y + b!.height) + 16;
    await page.screenshot({
      path: shotPath("design-menu.png"),
      clip: { x, y, width: right - x, height: bottom - y },
    });
  });

  test("p5stage の更新の札 @shots", async ({ page }) => {
    // 本番の版が変わった場面を、`/api/revision` の差し替えと時計の早送りで作る
    // (e2e/update-notice.spec.ts と同じ)。
    await page.clock.install();
    await page.route("**/api/revision", (route) =>
      route.fulfill({ json: { sha: "f".repeat(40) } })
    );
    const showTag = async () => {
      for (const time of ["05:00", "02:00"]) {
        await Promise.all([
          page.waitForResponse("**/api/revision"),
          page.clock.fastForward(time),
        ]);
      }
      await expect(page.locator("#update-tag")).toBeVisible();
    };
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: "dark" });
    await openEditor(page);
    await showTag();
    await settle(page);
    await page.screenshot({
      path: shotPath("update-notice-editor.png"),
      clip: { x: 0, y: 0, width: 1280, height: 120 },
    });

    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/@e2e-author/E2EPublicSketch0");
    await showTag();
    await settle(page);
    await page.screenshot({
      path: shotPath("update-notice-sketch.png"),
      clip: { x: 0, y: 0, width: 1280, height: 120 },
    });
  });

  test("共通のホバー (動き) @shots", async ({ browser }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      colorScheme: "dark",
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const start = Date.now();
      await page.goto("/");
      await settle(page);
      const from = (Date.now() - start) / 1000;
      for (const selector of [
        ".actions .button-primary",
        ".actions .button:not(.button-primary)",
      ]) {
        await page.locator(selector).hover();
        await page.waitForTimeout(600);
      }
      await page.mouse.move(0, 0);
      await page.goto("/tags/e2e-tag");
      await settle(page);
      for (const selector of [
        ".tag-chips a[aria-current]",
        ".grid-dense a.card",
      ]) {
        await page.locator(selector).first().hover();
        await page.waitForTimeout(600);
      }
      await page.mouse.move(0, 0);
      await page.waitForTimeout(400);
      await saveMotion(page, testInfo, {
        file: "hover-motion.webp",
        from,
        clip: { x: 0, y: 0, ...MOTION_VIEWPORT },
      });
    } finally {
      await context.close();
    }
  });

  test("プロフィールの見出しの作品 @shots", async ({ page }) => {
    // 本人の公開作品を保存して見出しに選ぶ (#493)。区切りとサムネイルを待つので長く取る。
    // 最後に外して、ほかの撮影が見る本人のプロフィールに帯を残さない。
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    await openEditor(page);
    await login(page);
    await openEditor(page);
    await typeIntoEditor(
      page,
      "function setup(){ createCanvas(480,240); noStroke(); } function draw(){ background(20,30,60); for(let i=0;i<12;i++){ fill(255,120+i*10,80+i*12); circle(40+i*38+sin(frameCount*0.05+i)*12,120+cos(frameCount*0.04+i)*60,28); } }"
    );
    await page.keyboard.press("ControlOrMeta+Enter");
    const title = "見出しに置いた作品";
    const id = await saveNewSketch(page, title, "public");

    const endpoint = "/api/users/me/headline";
    await expect
      .poll(
        async () => {
          const response = await page.request.put(endpoint, {
            headers: { Origin: WEB_ORIGIN },
            data: { sketchId: id },
          });
          if (!response.ok()) return 0;
          const body = (await response.json()) as { headline: unknown };
          return body.headline === null ? 0 : 1;
        },
        { message: "見出しに選べません", timeout: 60_000 }
      )
      .toBe(1);

    try {
      await page.goto(`/@${FAKE_VIEWER.login}`);
      await expect(page.locator("a.headline")).toBeVisible();
      await expect(
        page.locator("main[data-own-tabs-ready='true']")
      ).toBeAttached();
      await settle(page);
      await page.screenshot({ path: shotPath("profile-headline.png") });

      await page.getByRole("button", { name: "見出しの作品を選ぶ" }).click();
      await expect(
        page.getByRole("dialog", { name: "見出しの作品を選ぶ" })
      ).toBeVisible();
      await settle(page);
      await page.screenshot({ path: shotPath("profile-headline-dialog.png") });
      await page.keyboard.press("Escape");

      await page.setViewportSize({ width: 390, height: 844 });
      await settle(page);
      await page.screenshot({ path: shotPath("profile-headline-narrow.png") });
    } finally {
      await page.request.put(endpoint, {
        headers: { Origin: WEB_ORIGIN },
        data: { sketchId: null },
      });
    }
  });

  test("本人の限定公開の作品 @shots", async ({ page }) => {
    // 本人にだけ出るタブと、本人にだけ返す一覧 (#426)。並べるものを 1 つは持たせる。
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "限定公開の作品の見本", "unlisted");
    await page.goto(`/@${FAKE_VIEWER.login}`);
    const tab = await unlistedTab(page);
    await tab.click();
    await expect(
      page.getByRole("heading", { name: "限定公開の作品", exact: true })
    ).toBeVisible();
    await expect(page.locator(`a.card[href$="/${id}"]`)).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("own-unlisted.png") });
  });

  test("いいねした作品 @shots", async ({ page }) => {
    // 本人にだけ見える一覧 (#201)。並ぶのは種が付けてあるいいね (e2e/seed.sql)。
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await login(page);
    await page.goto("/likes");
    await expect(
      page.locator("#site-account[data-ready='true']")
    ).toBeAttached();
    // 入口 (アカウントメニューの項目) も同じ 1 枚に入れる。
    await page
      .locator("header.site-header")
      .getByRole("button", { name: /アカウントのメニュー/ })
      .click();
    await settle(page);
    await page.screenshot({ path: shotPath("likes.png") });
  });

  test("スタジオ @shots", async ({ page, browser }) => {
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
      // 出したコレクションで開き直すと、候補に「出しています」が添えられる (#397)。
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

    // 並べ替えは設定ページで、入れ替えてから 1 回で保存する (#397)。
    await page.goto(`${studioUrl}/settings`);
    await formsReady(page);
    const order = page.locator("#studio-order");
    await order
      .getByRole("button", { name: "「第 1 回 円を描く」を下へ" })
      .click();
    await expect(
      order.getByRole("button", { name: "並びを保存" })
    ).toBeEnabled();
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
    await access.locator("input[name='visibility'][value='unlisted']").check();
    await access.locator("input[name='joinPolicy'][value='open']").check();
    // 端へ寄せると固定のヘッダーが欄の上に写り込むので、画面の中ほどへ動かす。
    await access.evaluate((element) =>
      element.scrollIntoView({ block: "center" })
    );
    await settle(page);
    await access.screenshot({ path: shotPath("studio-access.png") });

    // 広げて保存し、未ログインの人の見え方を撮る。メンバーの作品は限定公開のまま
    // members の間に出したので、外からは見えない。
    await access.getByRole("button", { name: "保存" }).click();
    await answerConfirm(page, "広げる");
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
    await access.getByRole("button", { name: "保存" }).click();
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
    await edit.getByLabel("名前の入力例 (任意)").fill("学籍番号 氏名");
    const saved = page.waitForEvent("load");
    await edit.getByRole("button", { name: "保存" }).click();
    await saved;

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
    const collectionTitle = "第 1 回 ノイズで描く";
    await addCollection(page, {
      title: collectionTitle,
      deadline: "2099-01-20T23:59",
      shareWork: true,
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
        await editor.emulateMedia({ colorScheme: scheme });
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
        await page.emulateMedia({ colorScheme: scheme });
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
      await page.emulateMedia({ colorScheme: "light" });
      await page.setViewportSize({ width: 390, height: 844 });
      await openCollection(page);
      await openFocus(page);
      await page.screenshot({
        path: shotPath("studio-collection-focus-narrow.png"),
      });
    } finally {
      await context.close();
    }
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

  test("閲覧数 @shots", async ({ page }) => {
    // 作者にだけ出る閲覧数 (#201)。0 では何も伝わらないので、偽の Analytics Engine に
    // 昨日の点を置いて日次の集計を起こしておく (集計するのは終わった日だけ)。
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "tidal-glow-z2w", "public");
    const yesterday = Math.floor(Date.now() / 1000) - 24 * 60 * 60;
    await page.request.put(`${FAKE_GITHUB_ORIGIN}${FAKE_POINTS_PATH}/${id}`, {
      data: {
        points: ["visitor-1", "visitor-2", "visitor-3"].map((visitor) => ({
          visitor,
          timestamp: yesterday,
        })),
      },
    });
    // 保存の直後のページには、まだ中身が出ない (#718)。
    await waitForSeal(page, id);
    await page.request.get("/__scheduled");

    // URL で直接移らず、エディタの出口から移る。出口が編集の回を区切るので、保存した版が
    // 作品の顔になる (ADR 0108)。区切る前に開くと実行面が出ない (#723)。
    await page.locator("#sketch-page-exit").click();
    await expect(page.locator(".sketch-page")).toBeVisible();
    await expect(page.locator("iframe")).toBeVisible();
    // 閲覧数は作者にだけ、「情報」に出る (ADR 0110 決定 3)。
    await openInfoPanel(page);
    await expect(page.locator("#sketch-views")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-views.png") });
  });

  test("作品の情報 @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await login(page);
    await saveNewSketch(page, "tidal-glow-z2w", "public");
    await openEditDrawer(page);
    await page
      .locator("#description-input")
      .fill("ゆらぐ格子の習作。\nクリックで色が変わります。");
    await page.locator("#tags-input").fill("generative, 格子");
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-info.png") });
    await page.locator("#sketch-info-confirm").click();
    await expect(page.locator("#sketch-info-confirm")).toHaveText(
      "保存しました"
    );
    await openInfoPanel(page);
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-info-panel.png") });
  });

  test("派生の作成 @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await login(page);

    // 他人の作品 (種) の派生のダイアログ。CC BY 4.0 になることを言う。
    await page.goto(`/@${SEED_AUTHOR}/${FOREIGN_SKETCH}`);
    await expect(
      page.locator(".sketch-actions[data-ready='true']")
    ).toBeAttached();
    await page.locator("#sketch-fork-button").click();
    await expect(page.locator("#fork-license-note")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("fork-dialog-license.png") });
  });

  test("派生の作成 (動き) @shots", async ({ browser }, testInfo) => {
    const size = { width: 390, height: 844 };
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: size,
      recordVideo: { dir: testInfo.outputPath("video"), size },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      await openEditor(page);
      await login(page);
      await page.goto(`/@${SEED_AUTHOR}/E2EForeignUnl001`);
      await page.locator("#sketch-fork-button").click();
      const dialog = page.locator("#fork-dialog");
      await expect(dialog).toBeVisible();
      await settle(page);
      const from = (Date.now() - startedAt) / 1000;
      await page.waitForTimeout(700);
      await dialog.getByRole("textbox").fill("星の軌道");
      await dialog.getByRole("radio", { name: "公開", exact: true }).check();
      await page.waitForTimeout(1800);
      await dialog.getByRole("radio", { name: "限定公開" }).check();
      await page.waitForTimeout(900);
      await saveMotion(page, testInfo, {
        file: "fork-visibility-motion.webp",
        from,
        clip: { x: 0, y: 0, ...size },
      });
    } finally {
      await context.close();
    }
  });

  test("作品ページのライセンス @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    // ドロワーの事実の表だけを撮る (ページ全体では小さすぎて読めない — ADR 0079)。
    const facts = page.locator("#sketch-info .sketch-facts");

    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(`/@${SEED_AUTHOR}/${FOREIGN_SKETCH}`);
    await openInfoPanel(page);
    await expect(page.locator("#sketch-license")).toBeVisible();
    await settle(page);
    await facts.screenshot({ path: shotPath("sketch-license-badge.png") });

    await page.emulateMedia({ colorScheme: "dark" });
    await settle(page);
    await facts.screenshot({
      path: shotPath("sketch-license-badge-dark.png"),
    });
  });

  test("下書きの復元の知らせ @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await typeIntoEditor(page, "// 書きかけ");
    await expect(draftIndicator(page)).toBeVisible();

    // 保存前の新規の書きかけを戻すと、捨てて新しく始める道を添える (ADR 0115 決定 4)。
    await page.reload();
    await expect(page.locator("#draft-restored-discard")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("draft-restored-discard.png") });
  });

  test("作品が止まらなくなった知らせ @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    // 固まった iframe を含む画面は、描画が揃うのを待って撮れない。出る条件は
    // cross-origin.spec.ts が見るので、ここでは帯だけを出して姿を撮る。
    await page.locator("#stalled-banner").evaluate((banner: HTMLElement) => {
      banner.hidden = false;
    });
    await settle(page);
    await page.screenshot({ path: shotPath("stalled-banner.png") });
    await page.evaluate(() => {
      document.getElementById("stalled-banner")!.hidden = true;
      document.getElementById("reopen-failed-banner")!.hidden = false;
    });
    await page.screenshot({ path: shotPath("reopen-failed-banner.png") });
    await page.evaluate(() => {
      document.getElementById("stalled-banner")!.hidden = false;
      document.getElementById("reopen-failed-banner")!.hidden = true;
    });

    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 375, height: 800 });
    await settle(page);
    await page.screenshot({
      path: shotPath("stalled-banner-narrow-light.png"),
    });

    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/edit/reopen");
    await page.screenshot({ path: shotPath("reopen-wait-narrow.png") });
  });

  test("別のタブでも開いている知らせ @shots", async ({ page, context }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "tidal-glow-z2w", "unlisted");
    const other = await context.newPage();
    await other.goto(`/edit?sketch=${id}`);
    await page.bringToFront();
    await expect(page.locator("#other-tab-banner")).toBeVisible();
    // 帯に重なる、保存の知らせが消えるのを待つ。
    await expect(toasts(page, "success")).toHaveCount(0);
    await settle(page);
    await page.screenshot({ path: shotPath("other-tab-banner.png") });

    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 375, height: 800 });
    await settle(page);
    await page.screenshot({
      path: shotPath("other-tab-banner-narrow-light.png"),
    });
    await other.close();
  });

  test("エディタの上端 (320・保存済み) @shots", async ({ page }) => {
    await openEditor(page);
    await login(page);
    await typeIntoEditor(
      page,
      "function setup(){ createCanvas(80,80); background(30); noLoop(); }"
    );
    await saveNewSketch(page, "tidal-glow-z2w", "public");
    // ライブの印まで並んだ姿を撮る (保存しただけでは始まらない — ADR 0108)。
    await startLive(page);
    await page.setViewportSize({ width: 320, height: 568 });
    await expect(page.locator("#broadcast-status")).toBeVisible();
    await page.locator("#broadcast-status").scrollIntoViewIfNeeded();
    await settle(page);
    // 保存の版とライブの印を一緒に撮る。
    await page.screenshot({ path: shotPath("editor-top-narrow-saved.png") });
  });

  test("エディタの上端 (狭い画面) @shots", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await openEditor(page);
    await addFile(page, "helper.js");
    await fileTab(page, "sketch.js").click();
    await setProjectName(page, "tidal-glow-z2w");
    await page.locator("#inspect-close").focus();
    await settle(page);
    // 下部のインスペクタまで画面全体を撮る。
    await page.screenshot({ path: shotPath("editor-top-narrow.png") });
  });

  test("右端のメニュー (横向き) @shots", async ({ page }) => {
    await openEditor(page);
    await login(page);
    await page.setViewportSize({ width: 844, height: 390 });
    await openAccountMenu(page);
    // 器の内側を下端までスクロールし、設定とログアウトが見える所を撮る (#672)。
    await page
      .locator("#account-menu")
      .evaluate((element) => element.scrollTo(0, element.scrollHeight));
    await settle(page);
    await page.screenshot({ path: shotPath("account-menu-landscape.png") });
  });

  test("設定ドロワー (狭い画面) @shots", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await openEditor(page);
    await openSettings(page);
    // 2 つ目の節 (新しい作品の既定) が見えるところまで、項目のパネルを下へスクロールする (#313)。
    await page
      .locator(".settings-panel-content")
      .evaluate((element) => element.scrollTo(0, element.scrollHeight));
    await settle(page);
    await page.screenshot({ path: shotPath("settings-narrow.png") });
  });

  test("操作モード @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await setProjectName(page, "tidal-glow-z2w");
    await page.locator("#inspect-close").focus();
    await page.locator("#view-art").click();
    await expect(page.locator("html")).toHaveAttribute("data-interact", "true");
    await settle(page);
    await page.screenshot({ path: shotPath("interact.png") });
  });

  test("分割表示 @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await setProjectName(page, "tidal-glow-z2w");
    await page.locator("#inspect-close").focus();
    await page.keyboard.press("ControlOrMeta+Shift+Backslash");
    await expect(page.locator("#split-divider")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("split.png") });

    // 設定は残るので、狭めればそのまま積んだ形になる。
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator("#split-divider")).toBeHidden();
    await settle(page);
    await page.screenshot({ path: shotPath("split-narrow.png") });
  });

  test("ライブ中 @shots", async ({ page, browser }) => {
    // 作者がエディタで開いてライブを始めている間 (#205・#691)。エディタを開いたまま、別の閲覧者が
    // 一覧・作品ページ・トップの棚を見る。
    const title = "tidal-glow-live";
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await login(page);
    // 雛形のままの作品は一覧に載らない (ADR 0084) ので、検索と棚に出すために書いてから保存する。
    await typeIntoEditor(
      page,
      "function setup(){ createCanvas(80,80); background(30); noLoop(); }"
    );
    const id = await saveNewSketch(page, title, "public");
    await startLive(page);
    await expect(page.locator("#broadcast-status")).toHaveClass(/is-live/);
    // 説明はツールチップ (ブラウザが描くので写らない)。写るのは印の色と位置。
    await settle(page);
    await page.screenshot({
      path: shotPath("live-editor-top.png"),
      clip: { x: 1280 - 344, y: 48, width: 344, height: 584 },
    });

    // ログインしていない閲覧者 (cookie を持たない別の文脈)。
    const viewer = await browser.newPage({
      baseURL: WEB_ORIGIN,
      viewport: { width: 1280, height: 800 },
    });
    try {
      await viewer.goto(`/search?q=${encodeURIComponent(title)}`);
      await expect(viewer.locator(".card-live").first()).toBeVisible();
      await settle(viewer);
      await viewer.screenshot({ path: shotPath("live-card.png") });

      await viewer.goto(`/@e2e-user/${id}`);
      await expect(viewer.locator(".sketch-broadcast")).toBeVisible();
      await expect(viewer.locator("iframe")).toBeVisible();
      await settle(viewer);
      await viewer.screenshot({ path: shotPath("live-sketch-page.png") });

      // トップの棚。ヒーローとの並びが見どころなので、ページの頭から棚の終わりまでを
      // 1 枚に収める (下の特徴・新着は home.png が写している)。
      await viewer.goto("/");
      const shelf = viewer.locator("section.live-shelf");
      await expect(shelf.locator(".card-live").first()).toBeVisible();
      await expect(viewer.locator("#hero-stage")).toHaveAttribute(
        "data-state",
        "running"
      );
      await settle(viewer);
      const box = await shelf.boundingBox();
      await viewer.screenshot({
        path: shotPath("live-shelf.png"),
        fullPage: true,
        ...(box !== null && {
          clip: { x: 0, y: 0, width: 1280, height: box.y + box.height },
        }),
      });
    } finally {
      await viewer.close();
    }
  });

  test("ライブの閲覧者数 @shots", async ({ page, browser }) => {
    // 作者がエディタで開いている作品を、ログインしていない閲覧者が 2 つのページで
    // 見ている (#205 第 4 段)。数は作品ページとエディタにだけ出る (一覧には出ない)。
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "tidal-glow-viewers", "public");
    await startLive(page);
    await expect(page.locator("#broadcast-status")).toHaveClass(/is-live/);

    const anonymous = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: { width: 1280, height: 800 },
    });
    try {
      const viewers = [await anonymous.newPage(), await anonymous.newPage()];
      for (const viewer of viewers) {
        await viewer.goto(`/@${FAKE_VIEWER.login}/${id}`);
        await expect(viewer.locator(".sketch-broadcast")).toBeVisible();
      }
      const shown = viewers[0];
      if (shown === undefined) throw new Error("閲覧者のページがありません");

      // 説明はツールチップ (ブラウザが描くので写らない)。写るのは数と位置。
      await expect(page.locator("#broadcast-status")).toHaveAttribute(
        "data-viewers",
        "2"
      );
      await settle(page);
      await page.screenshot({
        path: shotPath("live-viewers-editor-top.png"),
        clip: { x: 1280 - 344, y: 48, width: 344, height: 584 },
      });

      await expect(shown.locator(".sketch-broadcast-viewers")).toHaveAttribute(
        "data-viewers",
        "2"
      );
      await expect(shown.locator("iframe")).toBeVisible();
      await settle(shown);
      // 印は帯の右寄りの琥珀の点と人数 (ADR 0079)。帯とその少し下までを写す。
      const header = await shown.locator(".sketch-bar").boundingBox();
      await shown.screenshot({
        path: shotPath("live-viewers-sketch-page.png"),
        clip: {
          x: 0,
          y: 0,
          width: 1280,
          height: header !== null ? header.y + header.height + 16 : 240,
        },
      });
    } finally {
      await anonymous.close();
    }
  });

  test("ライブのリアクション @shots", async ({ page, browser }) => {
    // 作者が受け付けをオンにした作品に、ログインした 2 人目が作品ページから送る (#206)。
    // 表示は数秒で消えるので、届いたらすぐ撮る。
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "tidal-glow-reactions", "public");
    await startLive(page);
    await expect(page.locator("#broadcast-status")).toHaveClass(/is-live/);
    // 受け付けは共有欄の末尾。
    await page.locator("#share-toggle").click();
    await page.locator("#reactions-toggle").click();
    await expect(page.locator("#reactions-toggle")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await settle(page);
    await page.screenshot({
      path: shotPath("share-menu.png"),
      clip: { x: 1280 - 344, y: 48, width: 344, height: 584 },
    });
    await page.keyboard.press("Escape");

    const sender = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: { width: 1280, height: 800 },
    });
    try {
      const sending = await sender.newPage();
      await openEditor(sending);
      await loginAsSecondViewer(sending);
      await sending.goto(`/@${FAKE_VIEWER.login}/${id}`);
      await expect(sending.locator("#reaction-picker")).toBeVisible();
      await expect(sending.locator("iframe")).toBeVisible();

      // 送るボタンは手を動かした時だけ出る (#505)。
      await wakeSketchCards(sending);
      await sending.locator('.reaction-send[data-kind="clap"]').click();
      // 吹き出しは 4 秒の動きの終わりに消える。待つ処理の長さに左右されないよう、
      // 待たずに撮れる送り手の作品ページを先に撮る。
      await expect(
        sending.locator("#reaction-feed .reaction-bubble").first()
      ).toBeVisible();
      await sending.screenshot({
        path: shotPath("live-reactions-sketch-page.png"),
      });

      await expect(
        page.locator("#reaction-feed .reaction-bubble").first()
      ).toBeVisible();
      // 吹き出しは待つ対象から外す (待つと消えてから撮ることになる — #514)。
      await settle(page, { ignore: ".reaction-bubble" });
      await page.screenshot({ path: shotPath("live-reactions-editor.png") });
    } finally {
      await sender.close();
    }
  });

  /*
   * 動きの証跡 (#297)。録画はこの場面のために作るコンテキストにだけ掛ける (他の撮影まで
   * 録画すると重い。`test.use({ video })` は describe の中に置けない)。
   *
   * 場面を足すときは: SHOTS に `.webp` の項目を足し、`recordingPage` で開いたページで
   * 動かして最後に `saveMotion` を呼ぶ。切り出しの開始は `elapsed()` で、見せたい動きの
   * 少し前に取る。
   */
  test("カードのホバー再生 (動き) @shots", async ({ browser }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      // 録画はページを作ったときから回る。そこからの経過で、読み込みの後ろだけを切り出す。
      const page = await context.newPage();
      const startedAt = Date.now();
      const elapsed = (): number => (Date.now() - startedAt) / 1000;

      await page.goto(`/@${SEED_AUTHOR}`);
      const card = page.locator(`a.card[data-play-sketch='${SEED_SKETCH}']`);
      await card.scrollIntoViewIfNeeded();
      await expect(card).toBeVisible();
      await settle(page);
      const from = elapsed();
      const clip = await card.boundingBox();
      if (clip === null) throw new Error("カードが画面にありません");

      // 静止画 → 乗せて動き出す → 外して静止画へ戻る、を一続きで見せる。
      await page.waitForTimeout(1000);
      await card.hover();
      await expect(card).toHaveAttribute("data-play", "playing");
      await page.waitForTimeout(2500);
      await page.mouse.move(0, 0);
      await expect(card).not.toHaveAttribute("data-play");
      await page.waitForTimeout(1000);

      await saveMotion(page, testInfo, {
        file: "card-hover-motion.webp",
        from,
        clip,
      });
    } finally {
      await context.close();
    }
  });

  test("ページ遷移 (動き) @shots", async ({ browser }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      const elapsed = (): number => (Date.now() - startedAt) / 1000;

      await page.goto("/");
      await settle(page);
      const from = elapsed();

      // トップ → ヘッダーの「作品」で一覧 → ロゴでトップへ戻る。帯が留まるのを見せる。
      await page.waitForTimeout(800);
      await page
        .locator(".site-header .site-nav-link", { hasText: "作品" })
        .click();
      await page.waitForURL("**/explore");
      await page.waitForTimeout(1200);
      await page.locator(".site-header .bar-logo").click();
      await page.waitForURL((url) => url.pathname === "/");
      await page.waitForTimeout(1200);

      await saveMotion(page, testInfo, {
        file: "page-transition-motion.webp",
        from,
        clip: {
          x: 0,
          y: 0,
          width: MOTION_VIEWPORT.width,
          height: MOTION_VIEWPORT.height,
        },
      });
    } finally {
      await context.close();
    }
  });

  test("インスペクタとメニュー (動き) @shots", async ({
    browser,
  }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      await openEditor(page);
      await settle(page);
      const from = (Date.now() - startedAt) / 1000;
      await page.waitForTimeout(700);
      await page.locator('[data-param="fontSize"]').press("ArrowRight");
      for (const id of [
        "inspect-side",
        "inspect-close",
        "inspect-open",
        "account-menu-toggle",
      ]) {
        await page.waitForTimeout(750);
        await page.locator("#" + id).click();
      }
      await expect(page.locator("#inspector")).toBeHidden();
      await page.waitForTimeout(1100);
      await page.keyboard.press("Escape");
      await expect(page.locator("#inspector")).toBeVisible();
      await page.waitForTimeout(750);
      await saveMotion(page, testInfo, {
        file: "inspector-motion.webp",
        from,
        clip: { x: 0, y: 0, ...MOTION_VIEWPORT },
      });
    } finally {
      await context.close();
    }
  });

  test("書いている間の帯 (動き) @shots", async ({ browser }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      const elapsed = (): number => (Date.now() - startedAt) / 1000;

      await openEditor(page);
      await page.locator("#editor .view-lines").click();
      await page.keyboard.press("End");
      await settle(page);
      const bar = page.locator(".editor-bar");
      const from = elapsed();

      // 出ている帯 → 打つと地が透ける → しばらく打ち続ける → 作品の上でポインタを
      // 動かしても透けたまま → 帯に乗せると戻る (#622 / ADR 0097)。
      await page.waitForTimeout(800);
      await page.keyboard.type(" // quiet while typing", { delay: 60 });
      await expect(bar).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await page.waitForTimeout(800);
      await page.mouse.move(640, 300, { steps: 8 });
      await page.waitForTimeout(600);
      await page.mouse.move(660, 20, { steps: 8 });
      await expect(bar).toHaveCSS("background-color", "rgb(11, 11, 12)");
      await page.waitForTimeout(1000);

      // 帯と、打っているコードの先頭の数行を切り出す。
      await saveMotion(page, testInfo, {
        file: "editor-bar-quiet-motion.webp",
        from,
        clip: { x: 0, y: 0, width: MOTION_VIEWPORT.width, height: 200 },
      });
    } finally {
      await context.close();
    }
  });

  test("エディタと作品ページの行き来 (動き) @shots", async ({
    browser,
  }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      const elapsed = (): number => (Date.now() - startedAt) / 1000;

      await openEditor(page);
      await login(page);
      await saveNewSketch(page, "tidal-glow-transition", "public");
      await expect(page.locator("#sketch-page-exit")).toBeVisible();
      await settle(page);
      const from = elapsed();

      // 作品ページへ移り、作品が描かれてから「エディタで開く」で戻る。
      await page.waitForTimeout(600);
      await page.locator("#sketch-page-exit").click();
      await expect(page.locator(".sketch-page")).toBeVisible();
      await expect(page.locator("#stage iframe")).toBeVisible();
      await page.waitForTimeout(1500);
      await page.locator("#sketch-edit-link").click();
      await expect(page.locator(".editor-bar")).toBeVisible();
      await page.waitForTimeout(1500);

      // 帯と作品の上の方。帯の右の群が動かないことと、実行面が留まることが見える高さ。
      await saveMotion(page, testInfo, {
        file: "bar-transition-motion.webp",
        from,
        clip: { x: 0, y: 0, width: MOTION_VIEWPORT.width, height: 360 },
      });
    } finally {
      await context.close();
    }
  });

  test("メニューの出現 (動き) @shots", async ({ browser }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      const elapsed = (): number => (Date.now() - startedAt) / 1000;

      await openEditor(page);
      await settle(page);
      const toggle = page.locator("#account-menu-toggle");
      const panel = page.locator("#account-menu");
      const from = elapsed();

      // 1 回目は開き切ってから、2 回目は開く動き (200ms) の途中で閉じて薄く消す。
      await page.waitForTimeout(600);
      await toggle.click();
      await expect(panel).toBeVisible();
      await page.waitForTimeout(2000);
      await toggle.click();
      await expect(panel).toBeHidden();
      await page.waitForTimeout(800);
      await toggle.click();
      await page.waitForTimeout(80);
      await toggle.click();
      await expect(panel).toBeHidden();
      await page.waitForTimeout(800);

      // 面は右上に開く。外枠と開閉ボタンが入るよう右上を切り出す。
      await saveMotion(page, testInfo, {
        file: "menu-appear-motion.webp",
        from,
        clip: {
          x: MOTION_VIEWPORT.width - 400,
          y: 0,
          width: 400,
          height: 240,
        },
      });
    } finally {
      await context.close();
    }
  });

  test("メニューの開閉 (動き) @shots", async ({ browser }, testInfo) => {
    test.setTimeout(60_000);
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      const elapsed = (): number => (Date.now() - startedAt) / 1000;

      await page.emulateMedia({ colorScheme: "dark" });
      await page.goto("/design#menu-h");
      await settle(page);
      // 開閉の 200ms は 15fps の録画では数コマにしかならないので、1/5 の速さで見せる
      // (WAAPI と CSS の transition の両方に効く)。
      const cdp = await context.newCDPSession(page);
      await cdp.send("Animation.enable");
      await cdp.send("Animation.setPlaybackRate", { playbackRate: 0.2 });

      const specimen = await page.locator("#design-menu").boundingBox();
      const from = elapsed();
      let bottom = 0;
      for (const kind of ["dynamic", "static"] as const) {
        const panel = page.locator(`#design-menu-${kind}-panel`);
        await page.waitForTimeout(500);
        await page.locator(`#design-menu-${kind} > button`).click();
        await page.waitForTimeout(1800);
        const box = await panel.boundingBox();
        bottom = Math.max(bottom, box!.y + box!.height);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(1500);
      }

      // 見本の帯と、開いたパネルの下端まで。
      const y = Math.max(0, specimen!.y - MOTION_PADDING);
      await saveMotion(page, testInfo, {
        file: "design-menu-motion.webp",
        from,
        clip: {
          x: 0,
          y,
          width: MOTION_VIEWPORT.width,
          height: Math.min(
            MOTION_VIEWPORT.height - y,
            bottom + MOTION_PADDING - y
          ),
        },
      });
    } finally {
      await context.close();
    }
  });

  test("確認の問い @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await addFile(page, "memo.txt");
    await typeIntoEditor(page, "e2e-memo");
    await fileTab(page, "memo.txt").locator(".file-tab-remove").click();
    await expect(confirmDialog(page)).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("confirm-danger.png") });
    await answerConfirm(page, "やめる");

    // 作品ページの削除 (箇条の多い問い) を狭い画面で。
    await login(page);
    const id = await saveNewSketch(page, "消す前の確認", "unlisted");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/@${FAKE_VIEWER.login}/${id}`);
    await expect(page.locator("#sketch-actions")).toHaveAttribute(
      "data-ready",
      "true"
    );
    // 削除は「情報」の中にある (#712)。
    await openInfoPanel(page);
    await page.locator("#sketch-delete-button").click();
    await expect(confirmDialog(page)).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("confirm-narrow.png") });
    await answerConfirm(page, "やめる");
  });

  test("確認の問い (動き) @shots", async ({ browser }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      const elapsed = (): number => (Date.now() - startedAt) / 1000;

      await openEditor(page);
      await addFile(page, "memo.txt");
      await typeIntoEditor(page, "e2e-memo");
      await settle(page);
      const from = elapsed();

      const remove = fileTab(page, "memo.txt").locator(".file-tab-remove");
      await page.waitForTimeout(600);
      await remove.click();
      await expect(confirmDialog(page)).toBeVisible();
      await page.waitForTimeout(1500);
      await answerConfirm(page, "やめる");
      await page.waitForTimeout(800);
      await remove.click();
      await page.waitForTimeout(1500);
      await answerConfirm(page, "削除する");
      await expect(fileTab(page, "memo.txt")).toHaveCount(0);
      await page.waitForTimeout(800);

      await saveMotion(page, testInfo, {
        file: "confirm-motion.webp",
        from,
        clip: { x: 0, y: 0, ...MOTION_VIEWPORT },
      });
    } finally {
      await context.close();
    }
  });

  test("ダイアログの出現 (動き) @shots", async ({ browser }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      const elapsed = (): number => (Date.now() - startedAt) / 1000;

      await openEditor(page);
      await openAccountMenu(page);
      await settle(page);
      const from = elapsed();

      await page.waitForTimeout(600);
      await page
        .locator("#account-menu .menu-item")
        .filter({ hasText: "ログイン" })
        .click();
      const dialog = page.locator("#login-consent");
      await expect(dialog).toBeVisible();
      await page.waitForTimeout(2000);
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await page.waitForTimeout(800);

      await saveMotion(page, testInfo, {
        file: "dialog-appear-motion.webp",
        from,
        clip: { x: 0, y: 0, ...MOTION_VIEWPORT },
      });
    } finally {
      await context.close();
    }
  });

  test("作品ページのドロワー (動き) @shots", async ({ browser }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      const elapsed = (): number => (Date.now() - startedAt) / 1000;

      await page.goto(`/@${SEED_AUTHOR}/${SEED_SKETCH}`);
      await expect(page.locator("#stage iframe")).toBeVisible();
      await settle(page);
      const from = elapsed();

      // 帯のボタンで開く → Escape で閉じる → もう一度開いて閉じるボタンで閉じる。
      await page.waitForTimeout(800);
      await openInfoPanel(page);
      await page.waitForTimeout(1200);
      await page.keyboard.press("Escape");
      await expect(page.locator("#sketch-info")).toBeHidden();
      await page.waitForTimeout(1000);
      const drawer = await openSideDrawer(page, "related");
      await page.waitForTimeout(1200);
      await drawer.getByRole("button", { name: "閉じる" }).click();
      await expect(drawer).toBeHidden();
      await page.waitForTimeout(1000);

      await saveMotion(page, testInfo, {
        file: "sketch-page-drawer-motion.webp",
        from,
        clip: { x: 0, y: 0, ...MOTION_VIEWPORT },
      });
    } finally {
      await context.close();
    }
  });

  test("作品ページの表示モード (動き) @shots", async ({
    browser,
  }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      const elapsed = (): number => (Date.now() - startedAt) / 1000;

      await page.goto(`/@${SEED_AUTHOR}/${SEED_SKETCH}`);
      await expect(page.locator("#stage iframe")).toBeVisible();
      await settle(page);
      const from = elapsed();

      // 既定 (コードを隠す) → コードを出す (重ね) → 分ける → コードを隠す。
      await page.waitForTimeout(1000);
      for (const [button, mode] of [
        ["code", "overlay"],
        ["split", "split"],
        ["code", "work"],
      ] as const) {
        await page.locator(`#view-${button}`).click();
        await expect(page.locator(".sketch-page")).toHaveAttribute(
          "data-view",
          mode
        );
        await page.waitForTimeout(1500);
      }

      await saveMotion(page, testInfo, {
        file: "sketch-page-view-mode-motion.webp",
        from,
        clip: { x: 0, y: 0, ...MOTION_VIEWPORT },
      });
    } finally {
      await context.close();
    }
  });

  test("作品の白枠 (動き) @shots", async ({ browser }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      const elapsed = (): number => (Date.now() - startedAt) / 1000;

      await page.goto("/@e2e-crowd");
      const cards = page.locator("a.card");
      await expect(cards.nth(2)).toBeVisible();
      await settle(page);
      const from = elapsed();

      // 200ms の白枠がどの点から伸びるかを見られるようにする。
      const cdp = await context.newCDPSession(page);
      await cdp.send("Animation.enable");
      await cdp.send("Animation.setPlaybackRate", { playbackRate: 0.2 });
      const first = (await cards.nth(0).boundingBox())!;
      const third = (await cards.nth(2).boundingBox())!;
      await page.mouse.move(first.x - 4, first.y + first.height / 4);
      for (const [index, fraction] of [0.25, 0.8, 0.4].entries()) {
        const box = (await cards.nth(index).boundingBox())!;
        const y = box.y + box.height * fraction;
        await page.mouse.move(box.x - 1, y);
        await page.mouse.move(box.x + 10, y);
        await page.waitForTimeout(1300);
      }
      await page.mouse.move(0, 0);
      await page.waitForTimeout(400);

      await saveMotion(page, testInfo, {
        file: "grid-hover-motion.webp",
        from,
        clip: {
          x: first.x,
          y: first.y,
          width: third.x + third.width - first.x,
          height: first.height,
        },
      });
    } finally {
      await context.close();
    }
  });

  test("作品ページの札の出し入れ (動き) @shots", async ({
    browser,
  }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      const elapsed = (): number => (Date.now() - startedAt) / 1000;

      await page.goto(`/@${SEED_AUTHOR}/${SEED_SKETCH}`);
      await expect(page.locator("#stage iframe")).toBeVisible();
      await expect(page.locator("#sketch-scrub")).toBeVisible();
      const from = elapsed();

      // 開いた直後は出ていて、触らなければ消える。
      const sketchPage = page.locator(".sketch-page");
      await expect(sketchPage).toHaveAttribute("data-cards", "hidden", {
        timeout: 10_000,
      });
      await page.waitForTimeout(1000);

      // 作品の上で動かすと出る (ランナーの知らせ)。止めるとまた消える。
      const stage = await page.locator("#stage").boundingBox();
      if (stage === null) throw new Error("実行面が見えていません");
      const cx = stage.x + stage.width / 2;
      const cy = stage.y + stage.height / 2;
      await page.mouse.move(cx, cy);
      await page.mouse.move(cx + 120, cy + 40, { steps: 15 });
      await expect(sketchPage).toHaveAttribute("data-cards", "shown");
      await expect(sketchPage).toHaveAttribute("data-cards", "hidden", {
        timeout: 10_000,
      });
      await page.waitForTimeout(1000);

      await saveMotion(page, testInfo, {
        file: "sketch-page-cards-motion.webp",
        from,
        clip: { x: 0, y: 0, ...MOTION_VIEWPORT },
      });
    } finally {
      await context.close();
    }
  });

  test("作品ページの版のシークバー (動き) @shots", async ({
    browser,
  }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      const elapsed = (): number => (Date.now() - startedAt) / 1000;

      await page.goto(`/@${SEED_AUTHOR}/${SEED_SKETCH}`);
      await expect(page.locator("#stage iframe")).toBeVisible();
      await expect(page.locator("#sketch-scrub")).toBeVisible();
      await settle(page);
      const from = elapsed();

      const range = page.locator(".sketch-scrub-range");
      const box = await range.boundingBox();
      if (box === null) throw new Error("シークバーが見えていません");
      const y = box.y + box.height / 2;

      // 右端 (最新) から左端へ引き、間を置いて右端へ戻す。札は手を動かした時だけ
      // 出て、消えている間は掴めない (#505)。
      await page.waitForTimeout(1000);
      await wakeSketchCards(page);
      await page.mouse.move(box.x + box.width - 4, y);
      await page.mouse.down();
      await page.mouse.move(box.x + 2, y, { steps: 20 });
      await page.mouse.up();
      await expect(page.locator("#sketch-past")).toBeVisible();
      await page.waitForTimeout(1500);
      await page.mouse.move(box.x + 2, y);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width - 4, y, { steps: 20 });
      await page.mouse.up();
      await expect(page.locator("#sketch-past")).toBeHidden();
      await page.waitForTimeout(1500);

      await saveMotion(page, testInfo, {
        file: "sketch-page-scrub-motion.webp",
        from,
        clip: { x: 0, y: 0, ...MOTION_VIEWPORT },
      });
    } finally {
      await context.close();
    }
  });
});
