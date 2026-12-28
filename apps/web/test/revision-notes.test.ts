/**
 * 版に付ける作者のメモ (#1566 / ADR 1566)。
 *
 * 約束: 秘密情報と端末のフォルダの場所は断る。伏せた版のメモは、版の一覧に並ばないので渡らない。
 * 版の片付けと作品の削除で、メモの行が残らない。
 */

import type { DatabaseSync } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  NOTE_MAX_LENGTH,
  normalizeNote,
  noteProblem,
} from "../src/lib/sketches/note-text";
import { setSessionHidden } from "../src/lib/sketches/hidden-sessions";
import {
  listRevisions,
  recordRevision,
} from "../src/lib/sketches/revision-log";
import {
  allNotes,
  notesOf,
  writeNote,
} from "../src/lib/sketches/revision-notes";
import { sealEdit } from "../src/lib/sketches/seal";
import {
  createSketchFromGist,
  deleteSketch,
  getSketch,
  setCurrentRevision,
} from "../src/lib/sketches/store";

import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

describe("メモの文", () => {
  it("1 行に整え、文の向きを変える文字は落とす", () => {
    expect(normalizeNote("  色を\n\n変えた\t\u202e青へ ")).toBe(
      "色を 変えた 青へ"
    );
    expect(normalizeNote("👩‍🎨 と作った")).toBe("👩‍🎨 と作った");
  });

  it("ふつうの文は通す", () => {
    for (const note of [
      "間を広げて、5 本目を足した",
      "and/or を試した。速さは 1/2",
      "参考: https://example.com/home/p5?q=1",
      "版 9e5681549bed から分けた",
      "a".repeat(NOTE_MAX_LENGTH),
      "😀".repeat(NOTE_MAX_LENGTH),
    ])
      expect(noteProblem(note), note).toBeNull();
    expect(noteProblem("あ".repeat(NOTE_MAX_LENGTH + 1))).toBe("note_too_long");
  });

  // 本物の鍵と見分けの付かない文字列をリポジトリに置かないよう、その場で組む。
  const x = "aB3".repeat(12);
  it.each([
    `ghp_${x}`,
    `github_pat_${x}`,
    `sk-${x}`,
    `AKIA${"A1B2".repeat(4)}`,
    `鍵は${x}です`,
    "https://user:pass@example.com/",
    "-----BEGIN PRIVATE KEY-----",
  ])("トークンや鍵の形を断る: %s", (note) => {
    expect(noteProblem(note)).toBe("note_secret");
  });

  it.each([
    "/Users/someone/p5/sketch.js を直した",
    "場所は/home/someone/work",
    "C:\\Users\\someone\\sketch.js",
    "D:/work/sketch.js",
    "file:///tmp/x",
  ])("端末のフォルダの場所を断る: %s", (note) => {
    expect(noteProblem(note)).toBe("note_path");
  });
});

describe("版に付ける", () => {
  const ID = "SSSSSSSSSSSSSSSS";
  const GIST = "gist-notes";
  const rev = (n: number): string => String(n).repeat(40);
  let sqlite: DatabaseSync;
  let db: D1Database;

  async function sketch() {
    const found = await getSketch(db, ID);
    if (found === null) throw new Error("作品が無い");
    return found;
  }

  beforeEach(async () => {
    sqlite = migratedSqlite();
    db = asD1(sqlite);
    sqlite.exec(
      "INSERT INTO users(id,login,created_at,updated_at) VALUES(7,'author',0,0)"
    );
    await createSketchFromGist(
      db,
      7,
      { title: "t", description: "", visibility: "public" },
      GIST,
      true,
      0,
      null,
      ID
    );
    // 2 回に分けて書き、5 は書いている途中: 1・2 / 3・4 / 5
    for (const n of [1, 2, 3, 4, 5]) {
      await recordRevision(db, GIST, rev(n), [], n * 100);
      await setCurrentRevision(db, ID, rev(n), null, n * 100, {
        fingerprint: "edited",
        template: false,
      });
      if (n % 2 === 0) await sealEdit(db, ID, n * 100 + 1);
    }
  });

  it("書く・直す・消す。持っていない版には付けられない", async () => {
    expect(await writeNote(db, GIST, rev(1), "はじめ", 1)).toBe(true);
    expect(await writeNote(db, GIST, rev(1), "書き始め", 2)).toBe(true);
    expect(await allNotes(db, GIST)).toEqual([
      { revision: rev(1), note: "書き始め" },
    ]);
    expect(await writeNote(db, GIST, rev(1), "", 3)).toBe(true);
    expect(await allNotes(db, GIST)).toEqual([]);
    expect(await writeNote(db, GIST, rev(9), "無い版", 4)).toBe(false);
    expect(await writeNote(db, "other", rev(1), "別の Gist", 4)).toBe(false);
  });

  it("書いている途中の版と引っ込めた回の版のメモは、ほかの人に並ぶ版からは引けない", async () => {
    for (const n of [1, 3, 5])
      await writeNote(db, GIST, rev(n), `メモ ${n}`, n);
    await setSessionHidden(db, await sketch(), 2, true, 1);
    const listed = await listRevisions(
      db,
      GIST,
      20,
      (await sketch()).sealedThrough,
      ID
    );
    const notes = await notesOf(
      db,
      GIST,
      listed.map((entry) => entry.revision)
    );
    expect([...notes.values()]).toEqual(["メモ 1"]);
    expect(await allNotes(db, GIST)).toHaveLength(3);
  });

  it("台帳から版が消えるとメモも消え、作品を消すと全部消える", async () => {
    for (const n of [1, 2]) await writeNote(db, GIST, rev(n), "メモ", n);
    sqlite
      .prepare("DELETE FROM gist_revisions WHERE gist_id = ? AND revision = ?")
      .run(GIST, rev(1));
    expect(await allNotes(db, GIST)).toEqual([
      { revision: rev(2), note: "メモ" },
    ]);
    expect(await deleteSketch(db, ID, 7, 999)).toBe(GIST);
    expect(await allNotes(db, GIST)).toEqual([]);
  });
});
