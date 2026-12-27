/** 保存・下書き・Gist への同期・サムネイル・作品情報の編集・ライブの印の文言 (#1312)。 */

import { defineMessages } from "./messages";

export const savingMessages = defineMessages(
  {
    /** 文を続ける。 */
    sentences: (...parts: string[]) => parts.join(". "),
    save: "Save",
    // 保存の状態
    unsaved: "Not saved",
    unsavedChanges: "You have unsaved changes",
    saving: "Saving…",
    saved: "Saved",
    savedAt: (time: string) => `Saved (${time})`,
    saveFailed: "Couldn't save",
    saveFailedStatus: (status: number) => `Couldn't save (${status})`,
    saveOffline: "Couldn't save. Check your connection",
    saveUnreadable: "Couldn't save (unexpected response)",
    saveUnconfirmed:
      "Couldn't confirm the save. Reload the page (your edits are in the draft)",
    saveUnfinished: "The save didn't finish. Try again",
    frozenStatus: "Can't save because its Gist was deleted",
    draftAt: (time: string) => `Draft kept on this device (${time})`,
    skippedSyntaxError: "The last run has a syntax error, so it wasn't saved",
    // 保存のボタンの札 (版の短い番号に続ける)
    unsavedMark: (revision: string) => `${revision} + unsaved`,
    savingLabel: "Saving",
    savingMark: (revision: string) => `${revision} saving`,
    failedLabel: "Not saved (failed)",
    failedMark: (revision: string) => `${revision} save failed`,
    frozenLabel: "Read-only",
    storage: "Where it's saved",
    storageOf: (place: string) => `${place}: where your sketch is saved`,
    close: "Close",
    // Gist への同期
    syncSignedOut:
      "Your GitHub login expired, so saves aren't reaching the Gist. Log in again to continue",
    syncStopped: "Syncing to the Gist has stopped",
    syncStoppedBecause: (reason: string) =>
      `Syncing to the Gist has stopped because ${reason}`,
    stopDiverged: "it was changed outside p5stage",
    stopBranch: "it has more than one branch",
    stopMissingCopy: "a saved revision can't be read",
    stopMismatch: "a revision can't be rebuilt",
    stopRejected: "GitHub rejected a revision",
    stopGone: "it's gone from GitHub",
    syncResumable:
      "Your saves are kept on p5stage. Press “Check and resume” to continue",
    syncGone:
      "Your saves are kept on p5stage. Get the latest with “Download ZIP” in About",
    syncStoppedBanner:
      "Syncing to the Gist has stopped. Your saves are kept on p5stage.",
    syncResume: "Check and resume",
    // 制限
    saveLimit: (limit: number) =>
      `You've reached the limit of ${limit} saves an hour`,
    githubLimit: "You've reached GitHub's rate limit",
    limitedAuto: (reason: string, time: string) =>
      `${reason}. It will save by itself after ${time}`,
    limitedRetry: (reason: string, time: string) =>
      `${reason}. Save again after ${time}`,
    // ログイン・同意
    loggedOut: "You've been logged out. Log in again",
    termsRequired: "You need to agree to the Terms",
    logInAgain: "Log in again",
    logInReturn: "You'll come back to this sketch. Your work stays in a draft.",
    toGitHub: "Continue to GitHub",
    later: "Later",
    savedPublic: (license: string) => `Saved as public (license: ${license})`,
    savedUnlisted: (license: string) =>
      `Saved as unlisted (license: ${license})`,
    titleFailed: "Couldn't save the title",
    titleOffline: "Couldn't save the title. Check your connection",
    titleGistBehind:
      "Couldn't update the title in the Gist. The next save will update it",
    // 凍結
    frozen: "Its Gist was deleted on GitHub, so this sketch can't be edited",
    frozenBanner:
      "Its Gist was deleted on GitHub, so this sketch can't be edited. Continue in a new sketch.",
    continueInNew: "New sketch from this content",
    exportUnsent: "Get revisions not in the Gist",
    deleteSketch: "Delete this sketch",
    deleteFailed: "Couldn't delete the sketch",
    // 食い違い
    conflict:
      "This sketch was saved elsewhere first. Your edits are still here. Merge the latest revision, then save.",
    merge: "Merge the latest",
    openLatest: "Open the latest in another tab",
    latestFailed: "Couldn't load the latest revision. Try again later",
    latestUnreadable: (names: string) =>
      `Can't merge because the latest revision has files that are too large or not text: ${names}`,
    latestTooMany: (max: number) =>
      `Can't merge because the latest revision has more than ${max} files`,
    merged: "Merged the latest revision",
    mergedConflicts: (names: string) =>
      `Merged the latest revision. Your own version of ${names} was kept, so saving overwrites the latest changes`,
    // 下書き
    draftFailed: "Couldn't keep a draft",
    runsFailed:
      "Couldn't keep your runs on this device. Don't close this tab until it's saved",
    draftRestoredAt: (time: string) => `Restored your draft (${time})`,
    startOver: "Discard and start over",
    draftRestored: "Restored your draft",
    draftDiscarded: "Discarded the draft",
    discardDraftTitle: "Discard this draft?",
    discardDraftBody: "Your unsaved work will be lost.",
    discardDraftConfirm: "Discard",
    staleDraft: (time: string) =>
      `You have a draft based on an older revision (${time}). Editing without restoring it replaces it.`,
    restoreDraft: "Restore draft",
    discardDraft: "Discard draft",
    // ダウンロード
    download: "Download ZIP",
    downloadSavedOnly: "Only saved sketches can be downloaded",
    downloadOffline: "Couldn't prepare the download. Check your connection",
    downloadFailed: "Couldn't prepare the download. Try again later",
    downloadUnsaved: "This has your last save, without unsaved changes",
    downloadOmitted: (names: string) =>
      `This leaves out files that are only in the Gist (too large or not text): ${names}`,
    downloadIncomplete:
      "The Gist has too many files, so some are left out. Get them all from GitHub",
    // サムネイル
    thumbnail: "Thumbnail",
    capture: "Take a thumbnail (none yet)",
    recapture: "Take a new thumbnail",
    exitCapture: "Leave capture mode",
    captureHint: "Press to take one from the preview",
    captureActiveHint:
      "Press the preview for a still, or hold for motion. Press here to leave",
    captureLabel: (seconds: number) =>
      `Capture mode: press or Enter for a still, hold for ${seconds} seconds of motion, Esc to leave`,
    captureGuide: (seconds: number) =>
      `Press: still · Hold: ${seconds}s motion · Esc: leave`,
    cancel: "Cancel",
    recording: "Recording motion",
    recordingTime: (elapsed: string, total: string) =>
      `${elapsed} / ${total} s`,
    capturedImage: "Captured image",
    capturedStill: "Set this frame as the thumbnail",
    capturedMotion: (seconds: number) =>
      `Set ${seconds} seconds of motion as the thumbnail`,
    uncapturable:
      "Couldn't capture. The sketch has no canvas, or uses images from other sites",
    motionUncapturable: "Couldn't record motion",
    stillOnly: (reason: string) => `Set the still as the thumbnail. ${reason}`,
    captureUnsaved: "Save the sketch to add a thumbnail",
    captureFrozen: "Its Gist was deleted, so the thumbnail can't be changed",
    captureDirty: "Save your changes to take a thumbnail",
    captureNotShown: "Run the saved revision to take a thumbnail",
    captureImpossible:
      "This sketch can't be captured (no canvas, or it uses images from other sites)",
    thumbnailFailed: "Couldn't set the thumbnail",
    thumbnailOffline: "Couldn't set the thumbnail. Check your connection",
    thumbnailTooLarge: "Couldn't set the thumbnail because it's too large",
    motionUnsaved: "Save the sketch to add motion",
    motionFailed: "Couldn't set the motion",
    motionOffline: "Couldn't set the motion. Check your connection",
    motionTooLarge: "Couldn't set the motion because it's too large",
    // 作品情報の編集
    sketchInfo: "About this sketch",
    description: "Description",
    descriptionHint: "What it is, how to interact with it…",
    tagsField: "Tags",
    tagsHint: "generative, 3d, experiment",
    aiUse: "AI use",
    aiUndeclared: "Not stated",
    aiUndeclaredHint: "Shown as “Not stated” if you don't choose",
    aiFrozen: "Its Gist was deleted, so AI use can't be changed",
    saveInfo: "Save details",
    fieldRules: "About these fields",
    infoSaved: "Saved",
    infoFailed: "Couldn't save the details",
    infoOffline: "Couldn't save the details. Check your connection",
    infoRules: (description: number, tags: number, tag: number) =>
      `Up to ${description} characters, and ${tags} tags of ${tag} characters each.`,
    licenseNote:
      "Every p5stage sketch is licensed CC BY 4.0: free to reuse anywhere with credit. It covers only the parts you own, not other people's assets or libraries.",
    licenseAssets: (count: number) =>
      `This sketch uses ${count} asset ${count === 1 ? "file" : "files"}. For other people's work, put the source and license in the description`,
    aiNote: "Shown on the sketch page and in the Gist as stated by you.",
    // 作品情報の入力の断り
    remixNote: "Changes",
    remixNoteHint: "What you changed (optional)",
    remixNoteTooLong: (max: number) =>
      `Keep what you changed to ${max} characters or fewer`,
    descriptionTooLong: (max: number) =>
      `Keep the description within ${max} characters`,
    tagInvalid: "A tag has characters that can't be used",
    tagTooLong: (max: number) => `Keep each tag within ${max} characters`,
    tooManyTags: (max: number) => `You can add up to ${max} tags`,
    // 帯のライブの印
    livePublic: "Live — listed in “Live”. End it from Share",
    liveStudio: "Live — only studio members can see it. End it from Share",
    liveStudioAuto:
      "Studio members can see your work in progress, as set by the collection. Hide this session from Share",
    liveWith: (label: string, viewers: string) => `${label}. ${viewers}`,
    connecting: "Connecting…",
    liveRefused:
      "This tab isn't live. The sketch may be open in too many tabs, or can't go live now",
    // リアクションの受け付け
    reactions: "Accept reactions",
    reactionsStop: "Stop accepting reactions from people watching",
    reactionsStart: "Let logged-in people watching send emoji with their names",
    reactionsFailed: "Couldn't change the reactions setting",
    reactionsOffline:
      "Couldn't change the reactions setting. Check your connection",
    on: "On",
    // 作業中の画像 (#919)
    frameNotice:
      "While you write, studio members can see images of your sketch's screen, including any camera picture on it. The images disappear when you finish. Stop them anytime with the camera button above.",
    frameOk: "OK",
    frameOff: "Don't share this time",
    frameStop: "Stop sharing images (studio members can see them now)",
    frameResume: "Share images with studio members (off now)",
  },
  {
    sentences: (...parts) => parts.join("。"),
    save: "保存",
    unsaved: "未保存",
    unsavedChanges: "未保存の変更があります",
    saving: "保存中…",
    saved: "保存済み",
    savedAt: (time) => `保存しました (${time})`,
    saveFailed: "保存できませんでした",
    saveFailedStatus: (status) => `保存できませんでした (${status})`,
    saveOffline: "保存できませんでした。接続を確認してください",
    saveUnreadable: "保存できませんでした (応答を解釈できません)",
    saveUnconfirmed:
      "保存できたか確かめられませんでした。ページを読み込み直してください (編集は下書きに残っています)",
    saveUnfinished: "保存が終わりませんでした。もう一度押してください",
    frozenStatus: "Gist が削除されたため保存できません",
    draftAt: (time) => `下書きを端末に退避しました (${time})`,
    skippedSyntaxError: "構文エラーのため、最後の実行は自動保存していません",
    unsavedMark: (revision) => `${revision} + 未保存`,
    savingLabel: "保存中",
    savingMark: (revision) => `${revision} 保存中`,
    failedLabel: "保存失敗",
    failedMark: (revision) => `${revision} 保存失敗`,
    frozenLabel: "凍結",
    storage: "保存先と退避方法",
    storageOf: (place) => `${place} の保存先と退避方法`,
    close: "閉じる",
    syncSignedOut:
      "GitHub との連携が切れたため、Gist へ送れていません。ログインし直すと続きから送ります",
    syncStopped: "Gist への同期を止めています",
    syncStoppedBecause: (reason) => `${reason}、Gist への同期を止めています`,
    stopDiverged: "Gist が p5stage の外で変更されたため",
    stopBranch: "Gist のブランチが 1 本ではないため",
    stopMissingCopy: "送る版のコピーを読めないため",
    stopMismatch: "送る版を組み直せないため",
    stopRejected: "GitHub が版を受け付けなかったため",
    stopGone: "Gist が GitHub から消えたため",
    syncResumable:
      "保存した版は p5stage に残っています。「確かめて再開する」を押すと続けられます",
    syncGone:
      "保存した版は p5stage に残っていて、最新版は「情報」の「ZIP でダウンロード」で取り出せます",
    syncStoppedBanner:
      "Gist への同期が止まっています。保存した版は p5stage に残っています。",
    syncResume: "確かめて再開する",
    saveLimit: (limit) =>
      `保存の回数が 1 時間あたりの上限 (${limit} 回) に達しました`,
    githubLimit: "GitHub の利用制限に達しました",
    limitedAuto: (reason, time) =>
      `${reason}。${time} を過ぎたら自動で保存します`,
    limitedRetry: (reason, time) =>
      `${reason}。${time} を過ぎたら、もう一度保存してください`,
    loggedOut: "ログインが切れました。ログインし直してください",
    termsRequired: "利用規約への同意が必要です",
    logInAgain: "ログインし直す",
    logInReturn:
      "ログインの後、この作品に戻ります。書きかけの内容は下書きに残ります。",
    toGitHub: "GitHub へ進む",
    later: "あとで",
    savedPublic: (license) => `公開で保存しました (ライセンスは ${license})`,
    savedUnlisted: (license) =>
      `限定公開で保存しました (ライセンスは ${license})`,
    titleFailed: "名前を保存できませんでした",
    titleOffline: "名前を保存できませんでした。接続を確認してください",
    titleGistBehind:
      "Gist の見出しを新しい名前にできませんでした。次の保存で揃います",
    frozen: "GitHub 上で Gist が削除されたため、この作品は編集できません",
    frozenBanner:
      "GitHub 上で Gist が削除されたため、この作品は編集できません。続けるには、この中身で新しいスケッチを作ってください。",
    continueInNew: "この中身で新しいスケッチを作る",
    exportUnsent: "届いていない版を取り出す",
    deleteSketch: "この作品を削除",
    deleteFailed: "削除できませんでした",
    conflict:
      "この作品は、ほかの場所で先に保存されました。手元の編集は残っています。最新の版と合わせてから保存してください。",
    merge: "最新の版と合わせる",
    openLatest: "最新の版を別のタブで開く",
    latestFailed:
      "最新の版を読み込めませんでした。少し時間をおいて試してください",
    latestUnreadable: (names) =>
      `最新の版に読み込めないファイル (大きすぎるか、テキストでないもの) があるため、合わせられません: ${names}`,
    latestTooMany: (max) =>
      `最新の版のファイルが ${max} を超えているため、合わせられません`,
    merged: "最新の版と合わせました",
    mergedConflicts: (names) =>
      `最新の版と合わせました。${names} は手元の内容を残したので、保存すると最新の版の変更を上書きします`,
    draftFailed: "下書きを保存できません",
    runsFailed:
      "実行した版を端末に残せません。保存が済むまで、このタブを閉じないでください",
    draftRestoredAt: (time) => `下書きを復元しました (${time})`,
    startOver: "捨てて新しく始める",
    draftRestored: "下書きを復元しました",
    draftDiscarded: "下書きを捨てました",
    discardDraftTitle: "この下書きを捨てますか",
    discardDraftBody: "保存していない内容は失われます。",
    discardDraftConfirm: "破棄して始める",
    staleDraft: (time) =>
      `この作品の古い版から書いた下書きがあります (${time})。復元しないまま編集すると、今の編集で置き換わります。`,
    restoreDraft: "下書きを復元",
    discardDraft: "下書きを捨てる",
    download: "ZIP でダウンロード",
    downloadSavedOnly: "保存した作品だけをダウンロードできます",
    downloadOffline:
      "ダウンロードの準備ができませんでした。通信を確かめてやり直してください",
    downloadFailed:
      "ダウンロードの準備ができませんでした。少し時間をおいてやり直してください",
    downloadUnsaved:
      "未保存の変更は含みません。最後に保存した版をダウンロードします",
    downloadOmitted: (names) =>
      `Gist にだけあるファイル (大きすぎるか、テキストでないもの) は含みません: ${names}`,
    downloadIncomplete:
      "Gist のファイルが多すぎて読み込めなかった分は含みません。全部を取り出すには GitHub から取得してください",
    thumbnail: "サムネイル",
    capture: "サムネイルを撮る (まだありません)",
    recapture: "サムネイルを撮り直す",
    exitCapture: "撮影モードを抜ける",
    captureHint: "押すと実行プレビューで撮れます",
    captureActiveHint:
      "プレビューを押すとこのコマ、長押しで動き。もう一度押すと抜けます",
    captureLabel: (seconds) =>
      `撮影モード: 押すとこのコマ、長押しで動き (${seconds} 秒) をサムネイルにする。Enter でこのコマ、Esc で抜ける`,
    captureGuide: (seconds) =>
      `押すとこのコマ · 長押しで動き (${seconds} 秒) · Esc で抜ける`,
    cancel: "やめる",
    recording: "動きを撮っています",
    recordingTime: (elapsed, total) => `${elapsed} / ${total} 秒`,
    capturedImage: "撮った画面",
    capturedStill: "このコマをサムネイルにしました",
    capturedMotion: (seconds) => `動き (${seconds} 秒) をサムネイルにしました`,
    uncapturable:
      "撮影できませんでした。canvas が無い・外の画像で汚れている作品は撮れません",
    motionUncapturable: "動きを撮れませんでした",
    stillOnly: (reason) => `コマはサムネイルにしましたが、${reason}`,
    captureUnsaved: "保存した作品にサムネイルを付けられます",
    captureFrozen: "Gist が削除された作品のサムネイルは変えられません",
    captureDirty: "保存していない変更があります。保存すると撮れます",
    captureNotShown: "保存した版を実行すると撮れます",
    captureImpossible:
      "この作品は画面を撮れません (canvas が無い・外の画像で汚れている)",
    thumbnailFailed: "サムネイルを登録できませんでした",
    thumbnailOffline:
      "サムネイルを登録できませんでした (接続を確認してください)",
    thumbnailTooLarge: "サムネイルを登録できませんでした (画像が大きすぎます)",
    motionUnsaved: "保存した作品に動きを付けられます",
    motionFailed: "動きを登録できませんでした",
    motionOffline: "動きを登録できませんでした (接続を確認してください)",
    motionTooLarge: "動きを登録できませんでした (動画が大きすぎます)",
    sketchInfo: "作品情報",
    description: "説明",
    descriptionHint: "どんな作品か、操作の仕方など",
    tagsField: "タグ",
    tagsHint: "generative, 3d, 実験",
    aiUse: "AI の関与",
    aiUndeclared: "未申告",
    aiUndeclaredHint: "選ばなければ「未申告」と出ます",
    aiFrozen:
      "GitHub 上で Gist が削除されたため、AI の関与の申告は変えられません",
    saveInfo: "作品情報を保存",
    fieldRules: "入力の決まり",
    infoSaved: "保存しました",
    infoFailed: "作品の情報を保存できませんでした",
    infoOffline: "作品の情報を保存できませんでした。接続を確認してください",
    infoRules: (description, tags, tag) =>
      `説明は ${description} 文字まで。タグは ${tags} 個まで、1 つ ${tag} 文字まで。`,
    licenseNote:
      "p5stage の作品はすべて CC BY 4.0 (クレジットを残せば、外でも自由に使える) です。対象はあなたが権利を持つ部分だけで、他人の素材やライブラリは含みません。",
    licenseAssets: (count) =>
      `この作品は画像などのファイルを ${count} 個使っています。他の人の素材は、説明に出典とライセンスを書いてください`,
    aiNote: "作者の申告として、作品ページと Gist に出ます。",
    remixNote: "変えた所",
    remixNoteHint: "何を変えたか (任意)",
    remixNoteTooLong: (max) => `何を変えたかは ${max} 文字以内にしてください`,
    descriptionTooLong: (max) => `説明は ${max} 文字以内にしてください`,
    tagInvalid: "タグに使えない文字が含まれています",
    tagTooLong: (max) => `タグは ${max} 文字以内にしてください`,
    tooManyTags: (max) => `タグは ${max} 個までです`,
    livePublic:
      "ライブ — 一覧に「ライブ」として載っています (終えるときは「共有」のメニューから)",
    liveStudio:
      "ライブ — スタジオの所属者にだけ見えています (終えるときは「共有」のメニューから)",
    liveStudioAuto:
      "このスタジオの所属者に見えています — 作業中を見せ合うコレクションの設定です (この回だけ止めるときは「共有」のメニューから)",
    liveWith: (label, viewers) => `${label}。${viewers}`,
    connecting: "接続しています",
    liveRefused:
      "このタブはライブに加わっていません (同じ作品を開いているタブが多すぎるか、作品がいまライブにできない状態です)",
    reactions: "リアクションを受け付ける",
    reactionsStop:
      "リアクションの受け付けを止める (いまはライブを見ている人が絵文字を送れます)",
    reactionsStart:
      "リアクションを受け付ける (ログインしてライブを見ている人が、名前付きで絵文字を送れるようになります)",
    reactionsFailed: "リアクションの受け付けを切り替えられませんでした",
    reactionsOffline:
      "リアクションの受け付けを切り替えられませんでした (接続を確認してください)",
    on: "オン",
    frameNotice:
      "書いている間、作品の画面を撮った画像が、この作品を出したスタジオの所属者に見えます。画面に出ているカメラの映像も映ります。画像は書き終えると消えます。上の帯のカメラのボタンで、いつでも止められます。",
    frameOk: "わかりました",
    frameOff: "この回は撮らない",
    frameStop:
      "作業中の画像を止める — いまスタジオの所属者に見えています (押すとすぐ消えます)",
    frameResume:
      "作業中の画像を見せる — いまは止めています (スタジオの所属者に見えるようになります)",
  }
);
