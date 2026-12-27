/** 止まった Gist への同期を再開する画面と、エディタを開き直す間の画面の文言 (#1312)。 */

import { defineMessages } from "./messages";

export const syncMessages = defineMessages(
  {
    resumeTitle: "Resume syncing to the Gist",
    exportTitle: "Get revisions not in the Gist",
    backToEditor: "Back to the editor",
    gistDeleted:
      "The Gist was deleted on GitHub, so syncing can't resume. You can still download the revisions below.",
    loginAgain: "Log in again",
    checkAgain: "Check again",
    running: "This sketch is syncing normally.",
    // もう一度送るだけのとき。止めた理由ごと
    retryDiverged:
      "The Gist was changed outside p5stage, but there's nothing to choose now. You can continue syncing.",
    retryBranch:
      "The Gist has more than one branch. Delete the extra branches on GitHub, then send again.",
    retryRejected: "GitHub refused a revision.",
    retryMissingCopy: "Couldn't read the copy of a revision to send.",
    retryMismatch: "Couldn't rebuild a revision to send.",
    retryGone: "The Gist wasn't found on GitHub.",
    retryNote:
      "If it stops again, you can download the revisions not in the Gist below.",
    // 残すほうを選ぶとき
    chooseNote:
      "The Gist was edited on GitHub and no longer matches p5stage. Choose which version of each file to keep.",
    chooseHistory: (pending: number) =>
      `Nothing is lost: the version you don't choose stays in the Gist's history, and ${pending === 1 ? "the unsent revision is" : `all ${pending} unsent revisions are`} sent too.`,
    keptFiles: "These files can't be read here and stay as they are on GitHub:",
    onlyGithub: "Only on GitHub",
    onlyP5stage: "Only on p5stage",
    different: "Different",
    p5stageLine: "p5stage line",
    githubLine: "GitHub line",
    lineCount: (added: number, removed: number) =>
      `lines only on GitHub: ${added}, lines only on p5stage: ${removed}`,
    keepWhich: (name: string) => `Version of ${name} to keep`,
    useP5stage: "Use p5stage's version",
    useGithub: "Use GitHub's version",
    notOnP5stage: "Not on p5stage. Choosing this removes the file.",
    notOnGithub: "Not on GitHub. Choosing this removes the file.",
    cannotShow: "Too large or not text. It stays as it is on GitHub.",
    chooseFiles: (count: number) => `Files to choose (${count})`,
    presetFiles: (count: number) => `Files changed on one side (${count})`,
    presetNote: "The changed version is already selected.",
    sendAgain: "Send again",
    resume: "Resume with these files",
    resuming: "Resuming…",
    chooseAgain: "Load the latest and choose again",
    // GitHub の側を別の作品として保存する (#1230)
    copyTitle: "Keep both",
    copyNote:
      "Save GitHub's version as a new unlisted sketch. Then you can resume this one with p5stage's version.",
    copySave: "Save GitHub's version as a new sketch",
    copySaving: "Saving…",
    copySaved:
      "GitHub's version is saved as a new sketch. p5stage's version is selected for every file above, so you can resume.",
    copyOpen: "Open the new sketch",
    // 届いていない版
    unsent: (count: number) => `Revisions not in the Gist (${count})`,
    unsentNote: "The ZIP has every unsent revision, without images or sounds.",
    downloadZip: "Download ZIP",
    downloadPart: (from: number, to: number) => `Download ZIP (${from}–${to})`,
    // 止まらなくなった作品を開き直す間
    reopening: "Reopening",
    reopeningNote: (seconds: number) =>
      `Back to the editor in about ${seconds} seconds.`,
  },
  {
    resumeTitle: "Gist への同期を再開する",
    exportTitle: "Gist に届いていない版を取り出す",
    backToEditor: "エディタへ戻る",
    gistDeleted:
      "GitHub で Gist が削除されたため、同期は再開できません。届いていない版は、下から取り出せます。",
    loginAgain: "ログインし直す",
    checkAgain: "もう一度確かめる",
    running: "この作品の同期は止まっていません。",
    retryDiverged:
      "Gist が p5stage の外で変更されましたが、いまは選ぶものがありません。このまま続きから送れます。",
    retryBranch:
      "Gist のブランチが 1 本ではありません。GitHub で余分なブランチを消してから、もう一度送ってください。",
    retryRejected: "GitHub が版を受け付けませんでした。",
    retryMissingCopy: "送る版のコピーを読み取れませんでした。",
    retryMismatch: "送る版を組み直せませんでした。",
    retryGone: "GitHub に Gist が見つかりませんでした。",
    retryNote:
      "また止まるときは、下の「届いていない版」から手元に取り出せます。",
    chooseNote:
      "GitHub で Gist が編集され、p5stage の内容と違っています。残すほうをファイルごとに選んでください。",
    chooseHistory: (pending) =>
      `選ばなかったほうも Gist の履歴に残ります。まだ送っていない ${pending} 個の版も、すべて送ります。`,
    keptFiles:
      "次のファイルは中身を読み取れないので、GitHub にあるまま残します:",
    onlyGithub: "GitHub にだけある",
    onlyP5stage: "p5stage にだけある",
    different: "中身が違う",
    p5stageLine: "p5stage の行",
    githubLine: "GitHub の行",
    lineCount: (added, removed) =>
      `GitHub にだけある行が ${added}、p5stage にだけある行が ${removed}`,
    keepWhich: (name) => `${name} で残すほう`,
    useP5stage: "p5stage の内容を使う",
    useGithub: "GitHub の内容を使う",
    notOnP5stage:
      "p5stage にはありません。選ぶと、このファイルは無くなります。",
    notOnGithub: "GitHub にはありません。選ぶと、このファイルは無くなります。",
    cannotShow:
      "大きすぎるか文字ではないため、表示できません。GitHub にあるまま残します。",
    chooseFiles: (count) => `選ぶファイル (${count})`,
    presetFiles: (count) => `片側だけで変わったファイル (${count})`,
    presetNote: "変わったほうを選んであります。",
    sendAgain: "もう一度送る",
    resume: "この内容で再開する",
    resuming: "再開しています…",
    chooseAgain: "最新の状態で選び直す",
    copyTitle: "両方を残す",
    copyNote:
      "GitHub の内容を、限定公開の新しい作品として保存します。その後、この作品は p5stage の内容で再開できます。",
    copySave: "GitHub の内容を別の作品として保存",
    copySaving: "保存しています…",
    copySaved:
      "GitHub の内容を新しい作品として保存しました。上のファイルは、すべて p5stage の内容を選んであります。そのまま再開できます。",
    copyOpen: "新しい作品を開く",
    unsent: (count) => `届いていない版 (${count})`,
    unsentNote: "途中の版もすべて ZIP に入ります。画像や音声は入りません。",
    downloadZip: "ZIP でダウンロード",
    downloadPart: (from, to) => `${from}〜${to} 番を ZIP でダウンロード`,
    reopening: "開き直しています",
    reopeningNote: (seconds) => `${seconds} 秒ほどでエディタへ戻ります。`,
  }
);
