/**
 * 提出状況 (#1333 / ADR 1333)。誰がまだかを落とさず、主催以外には見せない。
 */

import { beforeEach, describe, expect, it } from "vitest";

import { loadStudioSubmissions } from "../src/lib/studios/store";
import {
  csvValue,
  submissionCsv,
  submissionTable,
  type Submission,
  type SubmissionPerson,
} from "../src/lib/studios/submissions";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const person = (
  userId: number,
  login: string,
  name: string | null = null,
  belongs = true
): SubmissionPerson => ({ userId, login, name, belongs });
const A = person(1, "a", "K10 山田");
const B = person(2, "b", "K2 佐藤");
const C = person(3, "c");
const GONE = person(4, "gone", null, false);

const COLLECTIONS = [
  { id: "one", title: "第 1 回", deadlineAt: 100 },
  { id: "two", title: "第 2 回", deadlineAt: null },
];
const submit = (
  who: SubmissionPerson,
  collectionId: string,
  addedAt: number,
  title = "作品"
): Submission => ({
  collectionId,
  person: who,
  sketchId: `${who.login}-${String(addedAt)}`,
  title,
  addedAt,
});

describe("表", () => {
  const table = submissionTable(
    COLLECTIONS,
    [A, B, C],
    [
      submit(A, "one", 150),
      submit(A, "one", 100),
      submit(B, "one", 101),
      submit(GONE, "two", 1),
    ]
  );

  it("名前の番号の順に並べ、名乗っていない人・外れた人を後ろに置く", () => {
    expect(table.rows.map(({ login }) => login)).toEqual([
      "b",
      "a",
      "c",
      "gone",
    ]);
  });

  it("1 つも出していないメンバーも行に出し、数はメンバーだけを数える", () => {
    expect(table.rows[2]).toMatchObject({ login: "c", cells: [null, null] });
    expect(table.collections.map(({ submitted }) => submitted)).toEqual([2, 0]);
    expect(table.members).toBe(3);
  });

  it("締切ちょうどは間に合い、1 つでも間に合っていれば締切後としない", () => {
    expect(table.rows[0]?.cells[0]).toMatchObject({ late: true });
    expect(table.rows[1]?.cells[0]).toMatchObject({
      late: false,
      entries: [
        { addedAt: 100, late: false },
        { addedAt: 150, late: true },
      ],
    });
  });
});

describe("CSV", () => {
  it.each([
    ["=1+1", "'=1+1"],
    ["+81", "'+81"],
    ["-2", "'-2"],
    ["@x", "'@x"],
    ["\t=1", "'\t=1"],
    ['=HYPERLINK("x","y")', `"'=HYPERLINK(""x"",""y"")"`],
    ["a,b", '"a,b"'],
    ["1 行\n2 行", '"1 行\n2 行"'],
    ["ふつう", "ふつう"],
  ])("%j を文字として読ませる", (value, expected) => {
    expect(csvValue(value)).toBe(expected);
  });

  it("まだの人の行も入れ、外れた人は出したものだけを入れる", () => {
    const csv = submissionCsv(
      submissionTable(
        COLLECTIONS.slice(0, 1),
        [A, C],
        [
          submit(A, "one", Date.UTC(2026, 3, 12, 5, 3), "=題"),
          submit(GONE, "one", 1),
        ]
      ),
      { locale: "ja", base: "https://p5stage.test/ja", truncated: false }
    );
    expect(csv.startsWith("\ufeff")).toBe(true);
    expect(csv.slice(1).split("\r\n")).toEqual([
      "名前,GitHub,コレクション,状態,提出日時 (JST),作品,URL",
      `K10 山田,a,第 1 回,締切後,2026-04-12 14:03,'=題,https://p5stage.test/ja/@a/a-${String(Date.UTC(2026, 3, 12, 5, 3))}`,
      ",c,第 1 回,まだ,,,",
      ",gone,第 1 回,提出,1970-01-01 09:00,作品,https://p5stage.test/ja/@gone/gone-1",
      "",
    ]);
  });

  it("入り切らなかったことを書く", () => {
    const csv = submissionCsv(submissionTable([], [], []), {
      locale: "en",
      base: "",
      truncated: true,
    });
    expect(csv).toContain("too many submissions");
  });
});

describe("読み込み", () => {
  let sql: ReturnType<typeof migratedSqlite>;
  beforeEach(() => {
    sql = migratedSqlite();
    sql.exec(
      `INSERT INTO users (id, login, created_at, updated_at) VALUES
         (1,'host',1,1),(2,'member',1,1),(3,'quiet',1,1),(4,'gone',1,1);
       INSERT INTO studios (id, owner_id, title, invite_token, created_at, updated_at)
         VALUES ('s', 1, '授業', 'token', 1, 1), ('other', 4, '別', 'token2', 1, 1);
       INSERT INTO studio_members (studio_id, user_id, role, joined_at, display_name) VALUES
         ('s',1,'host',1,'先生'),('s',2,'member',1,'学生'),('s',3,'member',1,NULL),('other',4,'host',1,NULL);
       INSERT INTO studio_collections (id, studio_id, title, position, draft, deadline_at, created_at, updated_at) VALUES
         ('b','s','第 2 回',2,0,NULL,1,1),('a','s','第 1 回',1,0,10,1,1),('d','s','準備中',3,1,NULL,1,1);
       INSERT INTO sketches (id, owner_id, title, visibility, deleted_at, created_at, updated_at) VALUES
         ('mine',2,'提出','unlisted',NULL,1,1),('left',4,'外れた人の','unlisted',NULL,1,1),
         ('pick',1,'教材','public',NULL,1,1),('dead',2,'削除','unlisted',5,1,1);
       INSERT INTO studio_entries (collection_id, sketch_id, added_by, added_at, added_revision, kind) VALUES
         ('a','mine',2,5,'r','entry'),('b','left',4,6,'r','entry'),
         ('a','pick',1,1,'r','pick'),('b','dead',2,7,'r','entry');`
    );
  });

  it("メンバーの提出だけを返す。ピック・削除した作品・準備中の回は入れない", async () => {
    const found = await loadStudioSubmissions(asD1(sql), "s", 1);
    expect(found?.collections.map(({ id }) => id)).toEqual(["a", "b"]);
    expect(found?.members.map(({ login }) => login).sort()).toEqual([
      "member",
      "quiet",
    ]);
    expect(
      found?.submissions.map(({ sketchId, person: by }) => [
        sketchId,
        by.name,
        by.belongs,
      ])
    ).toEqual([
      ["left", null, false],
      ["mine", "学生", true],
    ]);
  });

  it.each([
    ["メンバー", "s", 2],
    ["別のスタジオの主催", "s", 4],
    ["無いスタジオ", "none", 1],
  ])("%sには返さない", async (_name, studio, viewer) => {
    expect(await loadStudioSubmissions(asD1(sql), studio, viewer)).toBeNull();
  });
});
