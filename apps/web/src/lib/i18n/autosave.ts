/**
 * 自動保存の状態の文言 (#1463 / ADR 1461)。画面を問わず同じ言葉で出す。
 *
 * 見える言葉は印に添える一語だけ。事情と次に起きることは `…Detail` が言い、乗せたときの
 * 説明と読み上げに渡す (ADR 1461 決定 11)。
 */

import { defineMessages } from "./messages";

export const autosaveMessages = defineMessages(
  {
    allSaved: "All changes saved",
    saved: "Saved",
    savedAt: (time: string) => `Saved ${time}`,
    unsaved: "Not saved",
    unsavedInvalidDetail: "Not saved. Check the highlighted field",
    saving: "Saving…",
    savingSlowDetail: "Still saving…",
    offline: "Offline",
    offlineDetail: "Not saved. It will save when you're back online",
    failed: "Couldn't save",
    serverDetail: "Couldn't save. Trying again automatically",
    limited: (time: string) => `Waiting until ${time}`,
    limitedDetail: (time: string) => `Too many saves. It will save at ${time}`,
    loggedOutDetail: "Not saved because you've been logged out",
    logInAgain: "Log in again",
    failedBecause: (reason: string) => `Couldn't save. ${reason}`,
    retry: "Retry",
    blank: "Can't be empty",
    close: "Close",
    discardAsk: "Close without saving?",
    discardNote: "Some changes couldn't be saved. They'll be lost.",
    discard: "Discard and close",
  },
  {
    allSaved: "保存済み",
    saved: "保存しました",
    savedAt: (time) => `${time} に保存`,
    unsaved: "未保存",
    unsavedInvalidDetail: "未保存。印の付いた欄を確かめてください",
    saving: "保存中…",
    savingSlowDetail: "保存に時間がかかっています…",
    offline: "オフライン",
    offlineDetail: "未保存。つながったら自動で保存します",
    failed: "保存できません",
    serverDetail: "保存できません。自動でやり直しています",
    limited: (time) => `${time} まで待機`,
    limitedDetail: (time) => `保存の回数が上限です。${time} に自動で保存します`,
    loggedOutDetail: "ログインが切れたため、保存できません",
    logInAgain: "ログインし直す",
    failedBecause: (reason) => `保存できません。${reason}`,
    retry: "再試行",
    blank: "空にはできません",
    close: "閉じる",
    discardAsk: "保存せずに閉じますか",
    discardNote: "保存できていない変更は失われます。",
    discard: "捨てて閉じる",
  }
);
