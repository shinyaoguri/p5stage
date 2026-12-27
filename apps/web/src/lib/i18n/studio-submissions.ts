/** スタジオの提出状況 (#1333 / ADR 1333) の文言。画面と CSV の両方で使う。 */

import { defineMessages } from "./messages";

export const studioSubmissionsMessages = defineMessages(
  {
    title: "Submissions",
    studios: "Studios",
    member: "Member",
    submitted: "Submitted",
    late: "Late",
    missing: "Not yet",
    left: "No longer a member",
    empty: "No members or collections yet.",
    download: "Download CSV",
    count: (submitted: number, all: number) => `${submitted} of ${all}`,
    cell: (status: string, count: number, time: string) =>
      count > 1 ? `${status} (${count}): ${time}` : `${status}: ${time}`,
    truncated: (limit: number) =>
      `There are too many submissions. Only the latest ${limit} are included, so some people may be shown as “Not yet”.`,
    csvName: "Name",
    csvCollection: "Collection",
    csvStatus: "Status",
    csvTime: "Submitted at (JST)",
    csvSketch: "Sketch",
  },
  {
    title: "提出状況",
    studios: "スタジオ",
    member: "メンバー",
    submitted: "提出",
    late: "締切後",
    missing: "まだ",
    left: "外れた人",
    empty: "メンバーかコレクションがまだありません。",
    download: "CSV を保存",
    count: (submitted, all) => `${all} 件中 ${submitted} 件`,
    cell: (status, count, time) =>
      count > 1 ? `${status} (${count} 作品) ${time}` : `${status} ${time}`,
    truncated: (limit) =>
      `提出が多いため、新しい ${limit} 件だけを入れました。出した人が「まだ」になっていることがあります。`,
    csvName: "名前",
    csvCollection: "コレクション",
    csvStatus: "状態",
    csvTime: "提出日時 (JST)",
    csvSketch: "作品",
  }
);
