/** フォローとお知らせの文言 (#1561)。 */

import { defineMessages } from "./messages";

export const noticeMessages = defineMessages(
  {
    notices: "Notices",
    noticesUnread: "Notices (new)",
    closeNotices: "Close notices",
    noNotices: "No notices",
    loading: "Loading…",
    loadFailed: "Couldn't load",
    live: "Live",
    deadline: "Due soon",
    collection: "New collection",
    entries: "New submissions",
    minutesLeft: (count: number) => `${count} min left`,
    hoursLeft: (count: number) => `${count} h left`,
    follow: "Follow",
    following: "Following",
    unfollow: "Unfollow",
    followFailed: "Something went wrong. Try again later.",
    followingTitle: "Following | p5stage",
    followingLogIn: "Log in to see who you follow.",
    noFollowing: "You aren't following anyone yet.",
    findSketches: "Browse sketches",
  },
  {
    notices: "お知らせ",
    noticesUnread: "お知らせ (新着あり)",
    closeNotices: "お知らせを閉じる",
    noNotices: "お知らせはありません",
    loading: "読み込み中…",
    loadFailed: "読み込めませんでした",
    live: "ライブ",
    deadline: "締切が近い",
    collection: "新しいコレクション",
    entries: "届いた作品",
    minutesLeft: (count) => `あと ${count} 分`,
    hoursLeft: (count) => `あと ${count} 時間`,
    follow: "フォロー",
    following: "フォロー中",
    unfollow: "フォローをやめる",
    followFailed:
      "うまくいきませんでした。時間をおいてもう一度試してください。",
    followingTitle: "フォロー中 | p5stage",
    followingLogIn: "ログインすると、フォロー中の人がここに並びます。",
    noFollowing: "フォロー中の人はまだいません。",
    findSketches: "作品を見る",
  }
);
