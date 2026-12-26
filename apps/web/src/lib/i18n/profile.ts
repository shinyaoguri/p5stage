/** 作者のページの文言 (#1311)。 */

import { formatMonth } from "../time/date-time";
import { defineMessages } from "./messages";

export const profileMessages = defineMessages(
  {
    description: (login: string) => `p5.js sketches by ${login}`,
    profile: "Profile",
    profileTabs: "Profile sections",
    onGitHub: "View on GitHub",
    publicSketches: "Public sketches",
    joined: (at: number) => `Joined ${formatMonth(at, "en")}`,
    topTags: "Top tags",
    sketches: "Sketches",
    unlisted: "Unlisted",
    unlistedSketches: "Unlisted sketches",
    unlistedTitle: (login: string) => `Unlisted sketches | ${login} | p5stage`,
    noUnlisted: "No unlisted sketches.",
    stages: "Public stages",
    stagesAll: "All public stages",
    // 活動
    activity: "Activity",
    pastYear: "Past year",
    newSketches: "New",
    revisedSketches: "Updated",
    // 列は狭いので 3 字に縮める。
    monthLabel: (year: number, month: number) =>
      formatMonth(Date.UTC(year, month - 1, 1), "en").slice(0, 3),
    monthSummary: (
      year: number,
      month: number,
      created: number,
      revised: number
    ) => {
      const counts = [
        created > 0 ? `${created} new` : null,
        revised > 0 ? `${revised} updated` : null,
      ].filter((part) => part !== null);
      return `${formatMonth(Date.UTC(year, month - 1, 1), "en")}: ${counts.join(", ") || "no sketches"}`;
    },
    revisedTitle: (title: string) => `${title} (updated)`,
    // 見出しの作品
    openHeadline: "View sketch",
    chooseHeadline: "Choose a featured sketch",
    headlineNote: "Its moving thumbnail appears above your name.",
    headlineField: "Featured sketch",
    headlineNone: "None",
    headlineKept: "A sketch that isn't public (current choice)",
    headlineUnavailable: "Hidden until the sketch is public again.",
    headlineNoCandidates: "Make a sketch public to choose it here.",
    headlineGone: "You can't choose this sketch anymore. Reload and try again.",
    headlineSaved: "Featured sketch saved",
    headlineRemoved: "Featured sketch removed",
    failed: "Something went wrong. Try again later.",
    cancel: "Cancel",
    save: "Save",
  },
  {
    description: (login) => `${login} の p5.js スケッチ`,
    profile: "プロフィール",
    profileTabs: "プロフィールの表示",
    onGitHub: "GitHub で見る",
    publicSketches: "公開作品",
    joined: (at) => `${formatMonth(at, "ja")}から参加`,
    topTags: "よく使うタグ",
    sketches: "作品",
    unlisted: "限定公開",
    unlistedSketches: "限定公開の作品",
    unlistedTitle: (login) => `限定公開の作品 | ${login} | p5stage`,
    noUnlisted: "限定公開の作品はありません。",
    stages: "公開中のステージ",
    stagesAll: "すべての公開ステージを見る",
    activity: "活動",
    pastYear: "過去 1 年",
    newSketches: "新作",
    revisedSketches: "手を入れた作品",
    monthLabel: (_year, month) => `${month}月`,
    monthSummary: (year, month, created, revised) => {
      const counts = [
        created > 0 ? `新作 ${created} 作品` : null,
        revised > 0 ? `手を入れた作品 ${revised}` : null,
      ].filter((part) => part !== null);
      return `${year}年${month}月: ${counts.join("・") || "作品なし"}`;
    },
    revisedTitle: (title) => `${title} (手を入れた)`,
    openHeadline: "作品を見る",
    chooseHeadline: "見出しの作品を選ぶ",
    headlineNote: "名前の上に、動くサムネイルを出します。",
    headlineField: "見出しに置く作品",
    headlineNone: "置かない",
    headlineKept: "いま公開されていない作品 (選んだまま)",
    headlineUnavailable: "公開に戻るまで、見出しには出ません。",
    headlineNoCandidates: "作品を公開すると選べます。",
    headlineGone:
      "この作品は選べなくなりました。読み直してから選び直してください。",
    headlineSaved: "見出しの作品を保存しました",
    headlineRemoved: "見出しの作品を外しました",
    failed: "うまくいきませんでした。時間をおいてもう一度試してください。",
    cancel: "やめる",
    save: "保存",
  }
);
