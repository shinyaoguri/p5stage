/** Beta を使い始めるときの案内と、閉じた Beta の画面の文言 (#1312)。 */

import { defineMessages } from "./messages";

export const betaMessages = defineMessages(
  {
    beforeUse: "Before you use p5stage Beta",
    sameSketches:
      "Beta edits the same sketches as production. What you save here changes them there too.",
    mayBreak:
      "New versions are tried here first. Bugs may affect your sketches.",
    noUndo: "Do things that can't be undone, such as deleting, in production.",
    useBeta: "Use Beta",
    closed: "Beta is closed",
    closedNote: "You can continue your saved sketches in production.",
    checkingDrafts: "Checking this browser for unsaved drafts…",
    draftsLeft:
      "This browser has unsaved drafts. They don't move to production, so download any you need.",
    downloadDrafts: "Download drafts",
    checkFailed: "Couldn't check for unsaved drafts. Reload the page to retry.",
    unreadableDrafts: (count: number) =>
      count === 1 ? "1 draft can't be read." : `${count} drafts can't be read.`,
    downloaded: (count: number) =>
      count === 1 ? "Downloaded 1 draft." : `Downloaded ${count} drafts.`,
    downloadFailed: "Couldn't download the drafts. Try again.",
    untitled: "Untitled",
  },
  {
    beforeUse: "p5stage Beta を使う前に",
    sameSketches:
      "本番と同じ作品を編集します。Beta で保存した変更は、本番の作品にもそのまま入ります。",
    mayBreak:
      "新しい版を先に試す場所です。不具合が作品に影響することがあります。",
    noUndo: "作品の削除など、元に戻せない操作は本番で行います。",
    useBeta: "Beta を使う",
    closed: "Beta は閉じています",
    closedNote: "保存した作品は、本番でそのまま続けられます。",
    checkingDrafts: "未保存の下書きが無いか確かめています…",
    draftsLeft:
      "このブラウザに未保存の下書きがあります。本番には移らないので、必要なら保存してください。",
    downloadDrafts: "下書きを手元に保存",
    checkFailed:
      "未保存の下書きを確かめられませんでした。ページを読み直してください。",
    unreadableDrafts: (count) => `読み取れない下書きが ${count} 件あります。`,
    downloaded: (count) => `下書き ${count} 件を保存しました。`,
    downloadFailed: "保存できませんでした。もう一度押してください。",
    untitled: "名前の無い作品",
  }
);
