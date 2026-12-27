/** スタジオへ作品を出すダイアログ・印・感想の文言 (#1313)。 */

import { defineMessages } from "./messages";

export const submitMessages = defineMessages(
  {
    // 作品とコレクションの関係 (エディタとスタジオのページで同じ言葉にする — ADR 0086)
    submitted: "Submitted",
    placed: "Added",
    stale: (placed: string) => `${placed} (newer changes are saved)`,
    conflictPick: "Already submitted as a member, so it can't be a host's pick",
    conflictEntry: "Already here as a host's pick, so it can't be submitted",
    submit: "Submit",
    resubmit: "Submit again",
    place: "Add",
    replace: "Update",
    beforeOpen: "Not open yet",
    opensAt: (when: string) => `Opens ${when}`,
    closed: "Submissions closed at the deadline",
    limit: (count: number) =>
      `Up to ${count} ${count === 1 ? "sketch" : "sketches"} per person`,
    limitReached: (count: number) =>
      `Limit of ${count} reached. Withdraw one to submit another`,
    publicOnly: "Public sketches only",
    publicOnlyBlocked:
      "Public sketches only. Make this one public to submit it",
    draft: "Draft",
    late: "Past the deadline. It will be marked late",
    // 両方のダイアログ
    exposure:
      "Anyone with this studio's URL can see what's submitted here, even unlisted sketches.",
    staged: (stage: string) =>
      `Sketches here are projected on “${stage}”. Hosts can only project yours while it's public. You can make it public later without submitting again.`,
    publicMeans:
      "Public sketches can be found while you're still making them, and you can go live. Whenever you make it public, everyone can also see its past revisions.",
    joinFirst:
      "You can't submit to this call yet. Check on its page how to join and when it's open.",
    openCall: "Open the call",
    pickNote: "You're a host, so this is added as a host's pick.",
    cancel: "Cancel",
    sending: "Sending…",
    // エディタから
    heading: "Submit to a studio",
    checking: "Looking for collections…",
    frozen: "This sketch's Gist was deleted, so it can't be submitted.",
    visibility: "Visibility",
    unlistedChoice: "Unlisted (anyone with the URL)",
    publicChoice: "Public (shown in the gallery)",
    saveFirst: "This draft becomes a sketch first, then it's submitted.",
    saveChanges: "Your unsaved changes are saved first, then submitted.",
    notOwn:
      "You can only submit your own sketches. Remix this one to make it yours.",
    noTargets: "None of your studios has a collection to submit to.",
    openStudios: "Open studios",
    loadFailed: "Couldn't load the collections. Close this and try again.",
    saveFailed: (message: string) =>
      `Not submitted because it couldn't be saved: ${message}`,
    done: (studio: string, collection: string) =>
      `Submitted to “${collection}” in “${studio}”`,
    doneAgain: (studio: string, collection: string) =>
      `Submitted again to “${collection}” in “${studio}”`,
    pickDone: (studio: string, collection: string) =>
      `Added as a host's pick to “${collection}” in “${studio}”`,
    pickDoneAgain: (studio: string, collection: string) =>
      `Updated the host's pick in “${collection}” in “${studio}”`,
    // コレクションのページから
    to: (title: string) => `To “${title}”`,
    pickHeading: "Add a host's pick",
    entryHeading: "Submit a sketch",
    reference: "Or the URL of a sketch page (anyone's)",
    hideCode: "Hide the code (show only the running sketch)",
    hideCodeNote:
      "Unlisted sketches only. People who know the sketch's or Gist's URL can still see the code.",
    publicOnlyNote:
      "Public sketches only. You can make a sketch public in the editor or on its page.",
    hostsOnly: "Only hosts will see it.",
    noSketches: "You have no saved sketches.",
    openEditor: "Open the editor",
    ownSketches: "Your sketches",
    chooseSketch: "Sketch to submit",
    unlisted: (title: string) => `${title} (unlisted)`,
    chooseFirst: "Choose a sketch or enter a sketch URL",
    // 印
    awardHeading: "Award",
    awardOf: (title: string) => `“${title}”`,
    awardExample: "e.g. Best in Show",
    awardNote:
      "Only hosts see it until you publish the results. Then awarded sketches come first, lowest order number first.",
    awardLabel: (max: number) => `Award (up to ${max} characters)`,
    awardRank: (max: number) => `Order (1–${max}, lowest first)`,
    awardRemove: "Remove award",
    awardGive: "Give award",
    // 感想
    feedback: "Feedback",
    feedbackWrite: "Give feedback",
    feedbackCount: (count: number) => `Feedback (${count})`,
    feedbackLead: "Only this studio's hosts and members can read it.",
    feedbackEmpty: "No feedback yet.",
    feedbackArchived: "This studio is closed, so you can't add feedback.",
    feedbackField: (max: number) => `Your feedback (up to ${max} characters)`,
    feedbackLoadFailed: "Couldn't load the feedback",
    feedbackOffline: "Couldn't load the feedback. Check your connection",
    feedbackRevision: "Revision at the time",
    feedbackHeld: "Hidden from others while p5stage reviews it",
    feedbackDelete: "Delete",
    feedbackReport: "Report",
    feedbackDeleteOwn: "Delete your feedback?",
    feedbackDeleteOther: "Delete this feedback?",
    noUndo: "This can't be undone.",
    feedbackDeleteNote: (author: string) =>
      `This deletes feedback from ${author} and can't be undone. They aren't notified.`,
    feedbackRequired: "Enter your feedback",
    send: "Send",
    close: "Close",
  },
  {
    submitted: "提出済み",
    placed: "置いています",
    stale: (placed) => `${placed} (出した版より新しい保存があります)`,
    conflictPick: "メンバーとして出した作品なので、ここからは置き直せません",
    conflictEntry: "主催のピックとして置かれているので、ここからは出せません",
    submit: "出す",
    resubmit: "出し直す",
    place: "置く",
    replace: "置き直す",
    beforeOpen: "受付前",
    opensAt: (when) => `受付前 (${when} から)`,
    closed: "締切で受付を終えました",
    limit: (count) => `1 人 ${count} 作品まで`,
    limitReached: (count) =>
      `1 人 ${count} 作品までの上限に達しています (出した作品を取り下げてから出せます)`,
    publicOnly: "公開作品だけ",
    publicOnlyBlocked:
      "公開作品だけを受け付けます (公開に切り替えると出せます)",
    draft: "準備中",
    late: "締切を過ぎています (出すと締切後の印が付きます)",
    exposure:
      "ここに出すと、限定公開の作品も、このスタジオの URL を知る人に見えます。",
    staged: (stage) =>
      `この回の作品は「${stage}」に映します。主催が映せるのは、公開中だけです。限定公開で出しても、後から公開すれば映せます (出し直しは要りません)。`,
    publicMeans:
      "公開にすると、作っている途中から見つけてもらえ、公開ライブも始められます。いつ公開しても、それまでの制作の履歴も誰でも見られます。",
    joinFirst:
      "この募集には、まだ出せません。参加の仕方と受付の時期を、募集のページで確かめてください。",
    openCall: "募集のページを開く",
    pickNote: "あなたは主催なので、主催のピックとして置きます。",
    cancel: "やめる",
    sending: "送っています…",
    heading: "スタジオへ出す",
    checking: "出せるコレクションを確かめています…",
    frozen: "Gist が削除された作品なので、出せません。",
    visibility: "公開範囲",
    unlistedChoice: "限定公開 (URL を知る人だけ)",
    publicChoice: "公開 (ギャラリーに載る)",
    saveFirst: "まだ作品になっていません。作品にしてから出します。",
    saveChanges: "保存していない変更があります。保存してから出します。",
    notOwn: "出せるのは自分の作品だけです。派生させてから出してください。",
    noTargets: "所属するスタジオに、作品を出せるコレクションがありません。",
    openStudios: "スタジオの一覧を開く",
    loadFailed: "コレクションを読めませんでした。開き直してください。",
    saveFailed: (message) => `保存できなかったので、出していません: ${message}`,
    done: (studio, collection) =>
      `提出済み — 「${studio}」の「${collection}」に出しました`,
    doneAgain: (studio, collection) =>
      `提出済み — 「${studio}」の「${collection}」に出し直しました`,
    pickDone: (studio, collection) =>
      `「${studio}」の「${collection}」にピックとして置きました`,
    pickDoneAgain: (studio, collection) =>
      `「${studio}」の「${collection}」に置き直しました`,
    to: (title) => `「${title}」へ`,
    pickHeading: "ピックを置く",
    entryHeading: "作品を出す",
    reference: "または作品ページの URL (誰の作品でも)",
    hideCode: "コードを隠す (動きだけを見せる)",
    hideCodeNote:
      "限定公開の作品だけに付けられます。作品や Gist の URL を知る人にはコードが見えます。",
    publicOnlyNote:
      "公開作品だけを受け付けます。公開への切り替えは、エディタか作品のページで。",
    hostsOnly: "出した作品は主催だけが見ます。",
    noSketches: "保存した作品がありません。",
    openEditor: "エディタを開く",
    ownSketches: "自分の作品から",
    chooseSketch: "出す作品",
    unlisted: (title) => `${title} (限定公開)`,
    chooseFirst: "出す作品を選ぶか、作品の URL を入れてください",
    awardHeading: "印を付ける",
    awardOf: (title) => `「${title}」`,
    awardExample: "最優秀賞",
    awardNote:
      "発表するまで主催だけに見えます。発表すると、並び順の小さい作品から先頭に並びます。",
    awardLabel: (max) => `印 (${max} 文字まで)`,
    awardRank: (max) => `並び順 (1〜${max}。小さいほど先)`,
    awardRemove: "印を外す",
    awardGive: "付ける",
    feedback: "感想",
    feedbackWrite: "感想を書く",
    feedbackCount: (count) => `感想 ${count}`,
    feedbackLead: "このスタジオの所属者だけが読めます。",
    feedbackEmpty: "まだ感想はありません。",
    feedbackArchived: "受付を閉じたスタジオなので、新しく書けません。",
    feedbackField: (max) => `感想を書く (${max} 文字まで)`,
    feedbackLoadFailed: "感想を読めませんでした",
    feedbackOffline: "感想を読めませんでした。接続を確かめてください",
    feedbackRevision: "書いた時点の版",
    feedbackHeld: "運営の確認のため、ほかの人には表示していません",
    feedbackDelete: "消す",
    feedbackReport: "通報",
    feedbackDeleteOwn: "自分の感想を消しますか",
    feedbackDeleteOther: "この感想を消しますか",
    noUndo: "元に戻せません。",
    feedbackDeleteNote: (author) =>
      `${author} の感想を消します。元に戻せません。書いた人に知らせは届きません。`,
    feedbackRequired: "感想を書いてください",
    send: "送る",
    close: "閉じる",
  }
);
