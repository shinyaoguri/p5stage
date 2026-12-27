/** 自動保存の状態の文言 (#1463 / ADR 1461)。画面を問わず同じ言葉で出す。 */

import { defineMessages } from "./messages";

export const autosaveMessages = defineMessages(
  {
    allSaved: "All changes saved",
    saved: "Saved",
    savedAt: (time: string) => `Saved ${time}`,
    unsaved: "Not saved",
    unsavedInvalid: "Not saved. Check the highlighted field",
    saving: "Saving…",
    savingSlow: "Still saving…",
    offline: "Not saved. It will save when you're back online",
    server: "Couldn't save. Trying again automatically",
    limited: (time: string) => `Too many saves. It will save at ${time}`,
    loggedOut: "Not saved because you've been logged out",
    logInAgain: "Log in again",
    rejected: "Couldn't save",
    rejectedBecause: (reason: string) => `Couldn't save. ${reason}`,
    retry: "Try now",
    blank: "This can't be empty. The last saved text is kept",
  },
  {
    allSaved: "保存済み",
    saved: "保存しました",
    savedAt: (time) => `${time} に保存`,
    unsaved: "未保存",
    unsavedInvalid: "未保存。印の付いた欄を確かめてください",
    saving: "保存中…",
    savingSlow: "保存に時間がかかっています…",
    offline: "未保存。つながったら自動で保存します",
    server: "保存できません。自動でやり直しています",
    limited: (time) => `保存の回数が上限です。${time} に自動で保存します`,
    loggedOut: "ログインが切れたため、保存できません",
    logInAgain: "ログインし直す",
    rejected: "保存できませんでした",
    rejectedBecause: (reason) => `保存できませんでした。${reason}`,
    retry: "今すぐやり直す",
    blank: "空にはできません。前の内容が残っています",
  }
);
