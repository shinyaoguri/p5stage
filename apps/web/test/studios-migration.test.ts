/**
 * クラスからスタジオへの移し替え (migrations/0028 — #282 / ADR 0043 の決定 9)。
 *
 * 約束は「移した後のスタジオが、クラスのときと同じ挙動になる」こと。役割と種類の
 * 読み替え・学期を説明へ寄せること・旧表が消えることはどれも SQL の中にあるので、
 * Node 同梱の SQLite (`node:sqlite`) に実際のマイグレーションを当てて確かめる
 * (`license.test.ts` と同じやり方)。0028 より前を当てて旧表に行を作り、0028 を流す。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

const MIGRATIONS = new URL("../migrations/", import.meta.url);

const TEACHER = 1;
const STUDENT = 2;
const OTHER = 3;

let sqlite: DatabaseSync;

function migrate(filter: (name: string) => boolean): void {
  for (const name of readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .filter(filter)) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
}

const BEFORE = (name: string) => name < "0028";
const STUDIOS = (name: string) => name.startsWith("0028_");
const VISIBILITY = (name: string) => name.startsWith("0029_");
const DEFAULT_LICENSE = (name: string) => name.startsWith("0030_");
const HIDDEN_ENTRIES = (name: string) => name.startsWith("0031_");
const TEMPLATE = (name: string) => name.startsWith("0032_");
const DELETION = (name: string) => name.startsWith("0036_");

/** 表の行を素のオブジェクトで (`node:sqlite` の行は null プロトタイプ)。 */
function rows(sql: string): unknown[] {
  return sqlite
    .prepare(sql)
    .all()
    .map((row) => ({ ...row }));
}

function tableNames(): string[] {
  return sqlite
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name"
    )
    .all()
    .map((row) => String(row.name));
}

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  // D1 は外部キーを既定で確かめる。旧表を消す順もこれで確かめる。
  sqlite.exec("PRAGMA foreign_keys = ON");
  migrate(BEFORE);

  sqlite.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at) VALUES
       (${TEACHER}, 'teacher', NULL, 0, 0),
       (${STUDENT}, 'student', NULL, 0, 0),
       (${OTHER}, 'other', NULL, 0, 0)`
  );
  sqlite.exec(
    `INSERT INTO sketches (id, owner_id, gist_id, title, visibility, created_at, updated_at)
     VALUES ('SketchByStudent1', ${STUDENT}, 'g1', 's', 'unlisted', 0, 0),
            ('SketchByOther001', ${OTHER}, 'g2', 'o', 'public', 0, 0)`
  );

  // 学期と説明の組み合わせを 4 通り。1 つは閉じたクラス。
  sqlite.exec(
    `INSERT INTO classes
       (id, owner_id, title, description, term, invite_token, archived_at, created_at, updated_at)
     VALUES
       ('ClassBothFields1', ${TEACHER}, '両方', '説明の本文', '2027 前期', 'tok-both', NULL, 10, 11),
       ('ClassTermOnly001', ${TEACHER}, '学期だけ', '', 'Spring 2027', 'tok-term', NULL, 20, 21),
       ('ClassDescOnly001', ${TEACHER}, '説明だけ', 'こちらは' || char(10) || '2 行', '', 'tok-desc', NULL, 30, 31),
       ('ClassNeither0001', ${TEACHER}, 'どちらも無し', '', '', 'tok-none', 99, 40, 41)`
  );
  sqlite.exec(
    `INSERT INTO class_members (class_id, user_id, role, joined_at) VALUES
       ('ClassBothFields1', ${TEACHER}, 'teacher', 10),
       ('ClassBothFields1', ${STUDENT}, 'student', 12)`
  );
  sqlite.exec(
    `INSERT INTO class_collections
       (id, class_id, title, description, position, deadline_at, draft, created_at, updated_at)
     VALUES ('Collection000001', 'ClassBothFields1', '第 1 回', '課題', 0, 500, 1, 13, 14)`
  );
  sqlite.exec(
    `INSERT INTO class_submissions
       (collection_id, sketch_id, submitted_by, submitted_at, submitted_revision, kind)
     VALUES
       ('Collection000001', 'SketchByOther001', ${TEACHER}, 15, 'rev-example', 'example'),
       ('Collection000001', 'SketchByStudent1', ${STUDENT}, 600, 'rev-submission', 'submission')`
  );
});

describe("0028_studios", () => {
  it("学期は説明文の先頭に 1 行として寄せ、説明が空なら学期だけを説明にする", () => {
    migrate(STUDIOS);

    expect(
      rows("SELECT id, description FROM studios ORDER BY created_at")
    ).toEqual([
      { id: "ClassBothFields1", description: "2027 前期\n説明の本文" },
      { id: "ClassTermOnly001", description: "Spring 2027" },
      { id: "ClassDescOnly001", description: "こちらは\n2 行" },
      { id: "ClassNeither0001", description: "" },
    ]);
  });

  it("スタジオの他の列 (鍵・受付を閉じた時刻・時刻) はそのまま移り、学期の列は無くなる", () => {
    migrate(STUDIOS);

    expect(
      rows(
        `SELECT id, owner_id, title, invite_token, archived_at, created_at, updated_at
           FROM studios WHERE id IN ('ClassBothFields1', 'ClassNeither0001')
          ORDER BY created_at`
      )
    ).toEqual([
      {
        id: "ClassBothFields1",
        owner_id: TEACHER,
        title: "両方",
        invite_token: "tok-both",
        archived_at: null,
        created_at: 10,
        updated_at: 11,
      },
      {
        id: "ClassNeither0001",
        owner_id: TEACHER,
        title: "どちらも無し",
        invite_token: "tok-none",
        archived_at: 99,
        created_at: 40,
        updated_at: 41,
      },
    ]);
    const columns = sqlite
      .prepare("SELECT name FROM pragma_table_info('studios')")
      .all()
      .map((row) => String(row.name));
    expect(columns).not.toContain("term");
  });

  it("役割は teacher → host、student → member に読み替える", () => {
    migrate(STUDIOS);

    expect(
      rows(
        "SELECT studio_id, user_id, role, joined_at FROM studio_members ORDER BY user_id"
      )
    ).toEqual([
      {
        studio_id: "ClassBothFields1",
        user_id: TEACHER,
        role: "host",
        joined_at: 10,
      },
      {
        studio_id: "ClassBothFields1",
        user_id: STUDENT,
        role: "member",
        joined_at: 12,
      },
    ]);
  });

  it("コレクションは締切・準備中・並びを保ったまま移る", () => {
    migrate(STUDIOS);

    expect(rows("SELECT * FROM studio_collections")).toEqual([
      {
        id: "Collection000001",
        studio_id: "ClassBothFields1",
        title: "第 1 回",
        description: "課題",
        position: 0,
        deadline_at: 500,
        draft: 1,
        created_at: 13,
        updated_at: 14,
      },
    ]);
  });

  it("種類は example → pick、submission → entry に読み替え、出した時刻と版を保つ", () => {
    migrate(STUDIOS);

    expect(
      rows(
        `SELECT collection_id, sketch_id, added_by, added_at, added_revision, kind
           FROM studio_entries ORDER BY added_at`
      )
    ).toEqual([
      {
        collection_id: "Collection000001",
        sketch_id: "SketchByOther001",
        added_by: TEACHER,
        added_at: 15,
        added_revision: "rev-example",
        kind: "pick",
      },
      {
        collection_id: "Collection000001",
        sketch_id: "SketchByStudent1",
        added_by: STUDENT,
        added_at: 600,
        added_revision: "rev-submission",
        kind: "entry",
      },
    ]);
  });

  it("外部キーを確かめたまま旧表を消し切る (インデックスも残さない)", () => {
    migrate(STUDIOS);

    const tables = tableNames();
    expect(tables).toEqual(
      expect.arrayContaining([
        "studios",
        "studio_members",
        "studio_collections",
        "studio_entries",
      ])
    );
    expect(tables.filter((name) => name.startsWith("class"))).toEqual([]);
    expect(
      sqlite
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'class%'"
        )
        .all()
    ).toEqual([]);
    expect(sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("新しい表の CHECK は新しい言葉だけを受ける", () => {
    migrate(STUDIOS);

    expect(() =>
      sqlite.exec(
        `INSERT INTO studio_members (studio_id, user_id, role, joined_at)
         VALUES ('ClassTermOnly001', ${OTHER}, 'student', 0)`
      )
    ).toThrow(/CHECK/);
    // 主キーの重なりで断られたのと見分けるため、先に空けておく。
    sqlite.exec("DELETE FROM studio_entries");
    expect(() =>
      sqlite.exec(
        `INSERT INTO studio_entries
           (collection_id, sketch_id, added_by, added_at, added_revision, kind)
         VALUES ('Collection000001', 'SketchByOther001', ${OTHER}, 0, 'r', 'submission')`
      )
    ).toThrow(/CHECK/);
  });
});

describe("0029_studio_visibility", () => {
  it("移した後のスタジオと作品は、所属者だけ・招待 URL だけ・外に出していない、になる", () => {
    migrate(STUDIOS);
    migrate(VISIBILITY);

    expect(
      rows(
        "SELECT DISTINCT visibility, join_policy FROM studios ORDER BY visibility"
      )
    ).toEqual([{ visibility: "members", join_policy: "invite" }]);
    expect(rows("SELECT DISTINCT exposed FROM studio_entries")).toEqual([
      { exposed: 0 },
    ]);
  });

  it("open を選べるのは unlisted のときだけ (保存の段でも断る)", () => {
    migrate(STUDIOS);
    migrate(VISIBILITY);

    expect(() =>
      sqlite.exec(
        "UPDATE studios SET join_policy = 'open' WHERE id = 'ClassBothFields1'"
      )
    ).toThrow(/CHECK/);
    sqlite.exec(
      `UPDATE studios SET visibility = 'unlisted', join_policy = 'open'
        WHERE id = 'ClassBothFields1'`
    );
    // open のまま範囲だけを狭めることもできない (参加の導線だけが残る)。
    expect(() =>
      sqlite.exec(
        "UPDATE studios SET visibility = 'members' WHERE id = 'ClassBothFields1'"
      )
    ).toThrow(/CHECK/);
  });

  it("知らない値 (public など) は受けない", () => {
    migrate(STUDIOS);
    migrate(VISIBILITY);

    expect(() =>
      sqlite.exec("UPDATE studios SET visibility = 'public'")
    ).toThrow(/CHECK/);
    expect(() => sqlite.exec("UPDATE studio_entries SET exposed = 2")).toThrow(
      /CHECK/
    );
  });
});

describe("0030_studio_default_license", () => {
  it("移した後のスタジオは既定のライセンスを持たない (勧めない)", () => {
    migrate(STUDIOS);
    migrate(VISIBILITY);
    migrate(DEFAULT_LICENSE);

    expect(rows("SELECT DISTINCT default_license FROM studios")).toEqual([
      { default_license: null },
    ]);
  });

  it("作品のライセンスと同じ 5 つの識別子だけを受ける", () => {
    migrate(STUDIOS);
    migrate(VISIBILITY);
    migrate(DEFAULT_LICENSE);

    sqlite.exec(
      "UPDATE studios SET default_license = 'CC-BY-4.0' WHERE id = 'ClassBothFields1'"
    );
    expect(() =>
      sqlite.exec("UPDATE studios SET default_license = 'GPL-3.0'")
    ).toThrow(/CHECK/);
  });
});

describe("0031_studio_hidden_entries", () => {
  function migrateAll(): void {
    migrate(STUDIOS);
    migrate(VISIBILITY);
    migrate(DEFAULT_LICENSE);
    migrate(HIDDEN_ENTRIES);
  }

  it("移した後のコレクションは誰にでも見せ、出した作品はコードを隠さない (今と同じ)", () => {
    migrateAll();

    expect(rows("SELECT DISTINCT hosts_only FROM studio_collections")).toEqual([
      { hosts_only: 0 },
    ]);
    expect(rows("SELECT DISTINCT hide_code FROM studio_entries")).toEqual([
      { hide_code: 0 },
    ]);
  });

  it("コードを隠せるのは主催のピックだけ (保存の段でも断る)", () => {
    migrateAll();

    sqlite.exec(
      "UPDATE studio_entries SET hide_code = 1 WHERE sketch_id = 'SketchByOther001'"
    );
    expect(() =>
      sqlite.exec(
        "UPDATE studio_entries SET hide_code = 1 WHERE sketch_id = 'SketchByStudent1'"
      )
    ).toThrow(/CHECK/);
    expect(() =>
      sqlite.exec("UPDATE studio_collections SET hosts_only = 2")
    ).toThrow(/CHECK/);
  });
});

describe("0032_studio_collection_template", () => {
  function migrateAll(): void {
    migrate(STUDIOS);
    migrate(VISIBILITY);
    migrate(DEFAULT_LICENSE);
    migrate(HIDDEN_ENTRIES);
    migrate(TEMPLATE);
  }

  it("移した後のコレクションは雛形を持たない (今と同じ)", () => {
    migrateAll();

    expect(
      rows("SELECT DISTINCT template_sketch_id FROM studio_collections")
    ).toEqual([{ template_sketch_id: null }]);
  });

  it("雛形はある作品だけを指せる", () => {
    migrateAll();

    sqlite.exec(
      "UPDATE studio_collections SET template_sketch_id = 'SketchByOther001'"
    );
    expect(() =>
      sqlite.exec(
        "UPDATE studio_collections SET template_sketch_id = 'NoSuchSketch0001'"
      )
    ).toThrow(/FOREIGN KEY/);
  });
});

describe("0036_studio_deletion_and_removal", () => {
  function migrateAll(): void {
    migrate(STUDIOS);
    migrate(VISIBILITY);
    migrate(DEFAULT_LICENSE);
    migrate(HIDDEN_ENTRIES);
    migrate(TEMPLATE);
    migrate(DELETION);
  }

  it("移した後のスタジオは消されておらず、外した記録も無い (今と同じ)", () => {
    migrateAll();

    expect(rows("SELECT DISTINCT deleted_at FROM studios")).toEqual([
      { deleted_at: null },
    ]);
    expect(tableNames()).toContain("studio_removed_members");
    expect(rows("SELECT * FROM studio_removed_members")).toEqual([]);
  });

  it("外した記録は 1 人 1 スタジオ 1 行で、ある利用者とスタジオだけを指せる", () => {
    migrateAll();

    const insert = (studioId: string, userId: number) =>
      sqlite.exec(
        `INSERT INTO studio_removed_members (studio_id, user_id, removed_by, removed_at)
         VALUES ('${studioId}', ${userId}, ${TEACHER}, 1)`
      );
    insert("ClassBothFields1", STUDENT);
    expect(() => insert("ClassBothFields1", STUDENT)).toThrow(/UNIQUE/);
    expect(() => insert("NoSuchStudio0001", STUDENT)).toThrow(/FOREIGN KEY/);
    expect(() => insert("ClassBothFields1", 999)).toThrow(/FOREIGN KEY/);
  });
});

describe("0050_studio_public (#455)", () => {
  // 上の beforeEach が 0028 より前を当て、クラスの行を作ってある。0028 から 0049 を当てる。
  const BEFORE_PUBLIC = (name: string) => name >= "0028" && name < "0050";
  const PUBLIC = (name: string) => name.startsWith("0050_");

  /** D1 はマイグレーションを 1 つのトランザクションで流す。`defer_foreign_keys` もその中で効く。 */
  function migrateInTransaction(filter: (name: string) => boolean): void {
    sqlite.exec("BEGIN");
    migrate(filter);
    sqlite.exec("COMMIT");
  }

  beforeEach(() => {
    migrate(BEFORE_PUBLIC);
    sqlite.exec(
      `INSERT INTO studios
         (id, owner_id, title, description, invite_token, archived_at, created_at,
          updated_at, visibility, join_policy, deleted_at, gist_clone, name_hint,
          moderation_hold)
       VALUES
         ('s-open', ${TEACHER}, '公開に近い', '説明', 'tok-1', NULL, 5, 6,
          'unlisted', 'open', NULL, 1, 'student_id', 'hidden'),
         ('s-closed', ${TEACHER}, '所属者だけ', '', 'tok-2', 7, 8, 9,
          'members', 'invite', 10, 0, NULL, NULL)`
    );
    sqlite.exec(
      `INSERT INTO studio_members (studio_id, user_id, role, joined_at)
       VALUES ('s-open', ${TEACHER}, 'host', 1), ('s-open', ${STUDENT}, 'member', 2)`
    );
    sqlite.exec(
      `INSERT INTO studio_collections (id, studio_id, title, position, created_at, updated_at)
       VALUES ('c-1', 's-open', '第 1 回', 0, 0, 0)`
    );
  });

  it("子の表の行を持ったまま、外部キーを確かめて作り直し、どの列の値も保つ", () => {
    const before = rows("SELECT * FROM studios ORDER BY id");
    migrateInTransaction(PUBLIC);

    expect(rows("SELECT * FROM studios ORDER BY id")).toEqual(before);
    expect(rows("PRAGMA foreign_key_check")).toEqual([]);
    expect(tableNames()).not.toContain("studios_copy");
    // 子の表は作り直した表を指したまま (存在しないスタジオへの所属は断る)。
    expect(() =>
      sqlite.exec(
        `INSERT INTO studio_members (studio_id, user_id, role, joined_at)
         VALUES ('missing', ${STUDENT}, 'member', 3)`
      )
    ).toThrow(/FOREIGN KEY/);
    const indexes = rows(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'studios' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    );
    expect(indexes).toEqual([
      { name: "studios_listed" },
      { name: "studios_moderated" },
      { name: "studios_owner" },
    ]);
  });

  it("public を受け、open は members 以外なら選べる", () => {
    migrateInTransaction(PUBLIC);
    sqlite.exec(
      "UPDATE studios SET visibility = 'public', join_policy = 'open' WHERE id = 's-open'"
    );
    sqlite.exec(
      "UPDATE studios SET visibility = 'public', join_policy = 'invite' WHERE id = 's-closed'"
    );
    expect(
      rows(
        "SELECT id, visibility, join_policy FROM studios WHERE id LIKE 's-%' ORDER BY id"
      )
    ).toEqual([
      { id: "s-closed", visibility: "public", join_policy: "invite" },
      { id: "s-open", visibility: "public", join_policy: "open" },
    ]);
  });

  it("知らない範囲と、members の open は断る", () => {
    migrateInTransaction(PUBLIC);
    expect(() =>
      sqlite.exec(
        "UPDATE studios SET visibility = 'everyone' WHERE id = 's-open'"
      )
    ).toThrow(/CHECK/);
    expect(() =>
      sqlite.exec(
        "UPDATE studios SET visibility = 'members' WHERE id = 's-open'"
      )
    ).toThrow(/CHECK/);
  });
});
