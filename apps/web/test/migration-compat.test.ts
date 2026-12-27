/**
 * 前の版の本体が、移行後の D1 で動き続けること (#833 / ADR 0158)。
 *
 * 本番への反映は preview → D1 → web の順 (`deploy.yml`)。マイグレーションを当ててから新しい
 * 本体が出るまでの間と、反映が途中で止まったとき (#666) は、**前の版の本体が新しいスキーマを
 * 読み書きする**。前の版が引く表や列を消す・名前を変えると、その間の要求が落ちる。
 *
 * なので表と列の削除・改名は 2 段に分ける (ADR 0158 の段階廃止)。先にコードから使うのをやめて
 * 本番へ出し、その版が本番に出た後の別の PR でマイグレーションを足す (0033 の作法)。ここは
 * その 2 段目を見落とさないための関所で、削除・改名の文を持つマイグレーションは、1 段目が
 * 本番に出たことを確かめた上で下の `REVIEWED` に理由ごと載せる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const MIGRATIONS = fileURLToPath(new URL("../migrations/", import.meta.url));

/**
 * 削除・改名の文を確かめ済みのマイグレーションと、前の版の本体が困らない理由。
 *
 * 載せるのは 1 段目 (コードから使うのをやめた変更) が本番に出た後だけ。表を作り直す
 * マイグレーション (CHECK を変えるため — SQLite は ALTER で変えられない) は、列と既定値を
 * そのまま保つことを確かめてから載せる。
 */
const REVIEWED: Readonly<Record<string, string>> = {
  "0028_studios.sql":
    "クラスをスタジオへ作り替えた (#282)。利用者がオーナーだけの開発中で、前の版との併存を考えずに一度で移した",
  "0033_drop_trending_score.sql":
    "人気順のコードを消した #359 が本番に出た後に、列と索引を落とした (2 段に分けた最初の例)",
  "0045_drop_license_choices.sql":
    "ライセンスを CC BY 4.0 に一本化し (#630)、選ぶための 2 列を落とした。本番に既存の作品が無い時期だった",
  "0050_studio_public.sql":
    "CHECK を広げるために studios を作り直した。列・既定値・索引は 0049 までと同じ",
  "0051_studio_feedback.sql":
    "CHECK を広げるために reports を作り直した。前の版が書く値は新しい CHECK も通る",
  "0068_ledger_without_rowid.sql":
    "gist_revisions と blob_refs を行 ID なしに作り直した (#1027)。列・主キー・索引・トリガーは同じで、前の版の本体もそのまま動く (ledger-without-rowid.test.ts)",
  "0090_collection_reports.sql":
    "CHECK を広げるために reports を作り直した (0051 と同じ)。列・既定値・索引は 0059 までと同じで、前の版が書く値は新しい CHECK も通る",
};

/** 前の版の本体が引く表・列を消す・名前を変える文。コメントは除いて見る。 */
function breakingStatements(sql: string): string[] {
  const code = sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
  // 同じマイグレーションの中で先に作った表 (作り直しの控え) を消すのは、前の版から見えない。
  // 同じ名前で消してから作り直す表は、作り直しとして見る (列が変わりうる)。
  const created = new Set<string>();
  const found: string[] = [];
  for (const raw of code.split(";")) {
    const statement = raw.replace(/\s+/g, " ").trim();
    if (statement === "") continue;
    const create = /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(\w+)/i.exec(
      statement
    );
    if (create !== null) {
      created.add((create[1] ?? "").toLowerCase());
      continue;
    }
    if (/\bDROP\s+COLUMN\b/i.test(statement)) found.push(statement);
    else if (/\bRENAME\b/i.test(statement)) found.push(statement);
    else {
      const dropped = /^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(\w+)/i.exec(
        statement
      );
      if (dropped !== null && !created.has((dropped[1] ?? "").toLowerCase())) {
        found.push(statement);
      }
    }
  }
  return found;
}

describe("前の版の本体が移行後の D1 で動き続ける (#833)", () => {
  const files = readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith(".sql"))
    .sort();

  it("表や列を消す・名前を変えるマイグレーションは、確かめ済みのものだけ", () => {
    const unreviewed = files.filter(
      (name) =>
        breakingStatements(readFileSync(MIGRATIONS + name, "utf8")).length >
          0 && !(name in REVIEWED)
    );
    expect(
      unreviewed,
      "前の版の本体が使う表・列を消していないか確かめ、1 段目が本番に出た後で REVIEWED に載せる (ADR 0158)"
    ).toEqual([]);
  });

  it("確かめ済みの一覧に、もう該当しないものや無いファイルを残さない", () => {
    const stale = Object.keys(REVIEWED).filter(
      (name) =>
        !files.includes(name) ||
        breakingStatements(readFileSync(MIGRATIONS + name, "utf8")).length === 0
    );
    expect(stale).toEqual([]);
  });
});

describe("breakingStatements", () => {
  it.each([
    "ALTER TABLE sketches DROP COLUMN title;",
    "alter table sketches drop column title",
    "ALTER TABLE sketches RENAME COLUMN title TO name;",
    "ALTER TABLE sketches RENAME TO works;",
    "DROP TABLE likes;",
    "DROP TABLE IF EXISTS likes;",
  ])("%s を見つける", (sql) => {
    expect(breakingStatements(sql)).toHaveLength(1);
  });

  it.each([
    "ALTER TABLE sketches ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;",
    "CREATE TABLE notes (id TEXT PRIMARY KEY);",
    "CREATE INDEX sketches_pinned ON sketches (pinned);",
    "DROP INDEX IF EXISTS sketches_trending;",
    "-- ALTER TABLE sketches DROP COLUMN title;\nSELECT 1;",
    "/* DROP TABLE likes; */ SELECT 1;",
    "CREATE TABLE likes_copy AS SELECT * FROM likes; DROP TABLE likes_copy;",
  ])("%s は前の版を困らせない", (sql) => {
    expect(breakingStatements(sql)).toEqual([]);
  });
});
