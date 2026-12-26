/** コードの差分 (`SketchDiff.astro`) の文言 (#1312)。 */

import { defineMessages } from "./messages";

export const diffMessages = defineMessages(
  {
    added: "Added",
    removed: "Deleted",
    modified: "Changed",
    before: "before",
    after: "after",
    removedLine: "Deleted line",
    addedLine: "Added line",
    count: (added: number, removed: number) =>
      `lines added: ${added}, lines deleted: ${removed}`,
    same: "The code is the same.",
    tooLarge: "This file is too large to compare.",
    omitted: "Not shown because many files changed.",
    empty: "This file is empty.",
    lineNumber: (side: string) => `Line number ${side}`,
    line: "Line",
    noNewline: "(no newline at the end)",
  },
  {
    added: "足したファイル",
    removed: "消したファイル",
    modified: "変えたファイル",
    before: "前",
    after: "後",
    removedLine: "消した行",
    addedLine: "足した行",
    count: (added, removed) => `${added} 行を足し、${removed} 行を消した`,
    same: "コードに違いはありません。",
    tooLarge: "ファイルが大きすぎるので、差分を出しません。",
    omitted: "変わったファイルが多いので、このファイルの差分は省きました。",
    empty: "中身の無いファイルです。",
    lineNumber: (side) => `${side}の行番号`,
    line: "行",
    noNewline: "(末尾に改行なし)",
  }
);
