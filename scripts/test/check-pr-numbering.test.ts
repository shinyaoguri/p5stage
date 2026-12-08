/**
 * `check-pr-numbering.mjs` の判定 (findConflicts) とコメントの本文。
 *
 * gh は呼ばない。main のファイル名と PR files API の形を直接渡す。
 */

import { describe, expect, it } from "vitest";

// @ts-expect-error -- JS のスクリプト (型定義を持たない)。
import * as guard from "../check-pr-numbering.mjs";

const { findConflicts, formatComment, MARKER_PREFIX } = guard;

const ADR = "docs/decisions";
const MIGRATIONS = "apps/web/migrations";

const main = {
  [ADR]: [
    "0000-record-architecture-decisions.md",
    "0056-studio-markdown-descriptions.md",
    "0057-studio-progress.md",
    "README.md",
  ],
  [MIGRATIONS]: ["0030_studio_default_license.sql", "0031_studio_hidden.sql"],
};

const added = (filename: string) => ({ filename, status: "added" });

describe("findConflicts", () => {
  it("PR が空いている番号を足すなら重ならない", () => {
    expect(
      findConflicts(main, [
        added(`${ADR}/0058-numbering-guard.md`),
        added(`${MIGRATIONS}/0032_new.sql`),
      ])
    ).toEqual([]);
  });

  it("PR が足した ADR が main の ADR と同じ番号なら重なる", () => {
    expect(findConflicts(main, [added(`${ADR}/0057-other.md`)])).toEqual([
      {
        dir: ADR,
        number: "0057",
        fromPr: ["0057-other.md"],
        fromMain: ["0057-studio-progress.md"],
      },
    ]);
  });

  it("PR が足したマイグレーションが main と同じ番号なら重なる", () => {
    expect(
      findConflicts(main, [added(`${MIGRATIONS}/0031_other.sql`)])
    ).toEqual([
      {
        dir: MIGRATIONS,
        number: "0031",
        fromPr: ["0031_other.sql"],
        fromMain: ["0031_studio_hidden.sql"],
      },
    ]);
  });

  it("ADR とマイグレーションが同じ番号を持つのは重なりとみなさない", () => {
    expect(findConflicts(main, [added(`${MIGRATIONS}/0057_x.sql`)])).toEqual(
      []
    );
  });

  it("既存のファイルを変更しただけの PR は重なりにしない", () => {
    expect(
      findConflicts(main, [
        { filename: `${ADR}/0057-studio-progress.md`, status: "modified" },
      ])
    ).toEqual([]);
  });

  it("PR が rename で番号を振り直したら、旧名は数えない", () => {
    const mainWithOld = {
      ...main,
      [ADR]: [...main[ADR], "0058-mine.md", "0058-theirs.md"],
    };
    expect(
      findConflicts(mainWithOld, [
        {
          filename: `${ADR}/0059-mine.md`,
          status: "renamed",
          previous_filename: `${ADR}/0058-mine.md`,
        },
      ])
    ).toEqual([]);
  });

  it("main 側だけで既に重なっている番号は、その PR の重なりとして返さない", () => {
    const broken = {
      ...main,
      [ADR]: [...main[ADR], "0056-dup.md"],
    };
    expect(
      findConflicts(broken, [added(`${ADR}/0058-numbering-guard.md`)])
    ).toEqual([]);
  });

  it("下位のディレクトリや番号の無いファイルは数えない", () => {
    expect(
      findConflicts(main, [
        added(`${ADR}/drafts/0057-draft.md`),
        added(`${ADR}/notes.md`),
      ])
    ).toEqual([]);
  });
});

describe("formatComment", () => {
  const conflicts = [
    {
      dir: ADR,
      number: "0057",
      fromPr: ["0057-other.md"],
      fromMain: ["0057-studio-progress.md"],
    },
  ];

  it("head SHA のマーカーと重なったファイルを書く", () => {
    const body = formatComment(conflicts, "abc123", true);
    expect(body.startsWith(`${MARKER_PREFIX}abc123 -->`)).toBe(true);
    expect(body).toContain("`0057-other.md` (この PR)");
    expect(body).toContain("`0057-studio-progress.md` (main)");
    expect(body).toContain("auto-merge を外しました");
  });

  it("auto-merge が掛かっていなければ、外したとは書かない", () => {
    expect(formatComment(conflicts, "abc123", false)).not.toContain(
      "auto-merge を外しました"
    );
  });
});
