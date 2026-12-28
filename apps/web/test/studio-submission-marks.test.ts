/**
 * シークバーに付ける提出の印 (#915 / ADR 0915) を、誰に返すか。
 *
 * Node 同梱の SQLite に実際のマイグレーションを全部当てて確かめる
 * (`studios-live-tie-store.test.ts` と同じやり方)。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import { getSketch } from "../src/lib/sketches/store";
import { listSubmissionMarks } from "../src/lib/studios/submission-marks";

/** `node:sqlite` を、ここで使う範囲の D1 の形に合わせる。 */
function asD1(sqlite: DatabaseSync): D1Database {
  const statement = (sql: string, args: SQLInputValue[]) => ({
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    all: () => Promise.resolve({ results: sqlite.prepare(sql).all(...args) }),
    first: () => Promise.resolve(sqlite.prepare(sql).get(...args) ?? null),
  });
  return {
    prepare: (sql: string) => statement(sql, []),
  } as unknown as D1Database;
}

const MIGRATIONS = new URL("../migrations/", import.meta.url);
const [HOST, AUTHOR, MEMBER, OUTSIDER] = [1, 2, 3, 4];
const SKETCH = "SubmittedSketch1";
const GIST = "gist-1";
const [R1, R2, R3] = ["1", "2", "3"].map((c) => c.repeat(40)) as [
  string,
  string,
  string,
];

let sqlite: DatabaseSync;

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const name of readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  sqlite.exec(`
    INSERT INTO users (id, login, avatar_url, created_at, updated_at) VALUES
      (${HOST}, 'host', NULL, 0, 0), (${AUTHOR}, 'author', NULL, 0, 0),
      (${MEMBER}, 'member', NULL, 0, 0), (${OUTSIDER}, 'outsider', NULL, 0, 0);
    INSERT INTO studios (id, owner_id, title, description, invite_token, visibility,
                         created_at, updated_at)
      VALUES ('studio', ${HOST}, 't', '', 'token', 'public', 0, 0);
    INSERT INTO studio_members (studio_id, user_id, role, joined_at) VALUES
      ('studio', ${HOST}, 'host', 1), ('studio', ${AUTHOR}, 'member', 2),
      ('studio', ${MEMBER}, 'member', 3);
    INSERT INTO studio_collections (id, studio_id, title, position, created_at, updated_at)
      VALUES ('c1', 'studio', '第 1 回', 0, 0, 0), ('c2', 'studio', '第 2 回', 1, 0, 0);
    INSERT INTO sketches (id, owner_id, gist_id, title, visibility, current_revision,
                          published_revision, sealed_through, created_at, updated_at)
      VALUES ('${SKETCH}', ${AUTHOR}, '${GIST}', 's', 'public', '${R3}', '${R2}', 20, 0, 0);
    INSERT INTO gist_revisions (gist_id, revision, created_at) VALUES
      ('${GIST}', '${R1}', 10), ('${GIST}', '${R2}', 20), ('${GIST}', '${R3}', 30);`);
});

function submit(collection: string, revision: string, kind = "entry"): void {
  sqlite.exec(`
    INSERT INTO studio_entries (collection_id, sketch_id, added_by, added_at, added_revision,
                                kind, exposed)
      VALUES ('${collection}', '${SKETCH}', ${kind === "pick" ? HOST : AUTHOR}, 0,
              '${revision}', '${kind}', 1)`);
}

async function marksFor(viewer: number): Promise<string[]> {
  const db = asD1(sqlite);
  const sketch = await getSketch(db, SKETCH);
  if (sketch === null) throw new Error("作品がありません");
  const marks = await listSubmissionMarks(db, sketch, GIST, viewer);
  return marks.map(({ revision, title }) => `${title}:${revision[0]}`);
}

describe("listSubmissionMarks", () => {
  it("提出を見られる所属者に、版と出した先の題を返す", async () => {
    submit("c1", R1);
    submit("c2", R2);
    for (const viewer of [HOST, AUTHOR, MEMBER]) {
      expect(await marksFor(viewer)).toEqual(["第 1 回:1", "第 2 回:2"]);
    }
  });

  it("所属していない人には、公開のスタジオに出した公開の作品でも返さない", async () => {
    submit("c1", R1);
    expect(await marksFor(OUTSIDER)).toEqual([]);
  });

  it("主催のピックは提出に数えない", async () => {
    submit("c1", R1, "pick");
    expect(await marksFor(AUTHOR)).toEqual([]);
  });

  it("準備中のコレクションのものは主催にだけ返す", async () => {
    submit("c1", R1);
    sqlite.exec("UPDATE studio_collections SET draft = 1");
    expect(await marksFor(HOST)).toEqual(["第 1 回:1"]);
    expect(await marksFor(MEMBER)).toEqual([]);
  });

  it("主催だけのコレクションのものは、主催と出した本人にだけ返す", async () => {
    submit("c1", R1);
    sqlite.exec("UPDATE studio_collections SET hosts_only = 1");
    expect(await marksFor(HOST)).toEqual(["第 1 回:1"]);
    expect(await marksFor(AUTHOR)).toEqual(["第 1 回:1"]);
    expect(await marksFor(MEMBER)).toEqual([]);
  });

  it("スタジオを抜けた・スタジオが消えたら返さない", async () => {
    submit("c1", R1);
    sqlite.exec(`DELETE FROM studio_members WHERE user_id = ${MEMBER}`);
    expect(await marksFor(MEMBER)).toEqual([]);
    sqlite.exec("UPDATE studios SET deleted_at = 1");
    expect(await marksFor(HOST)).toEqual([]);
  });

  it("編集の回の途中の版は、作者にだけ返す", async () => {
    submit("c1", R3);
    expect(await marksFor(AUTHOR)).toEqual(["第 1 回:3"]);
    expect(await marksFor(HOST)).toEqual([]);
    // 公開でライブ中なら、見ている人にも途中の版が並ぶ。
    sqlite.exec("UPDATE sketches SET live_since = 1");
    expect(await marksFor(HOST)).toEqual(["第 1 回:3"]);
  });

  it("引っ込めた回の版は、作者にだけ返す", async () => {
    submit("c1", R1);
    submit("c2", R2);
    sqlite.exec(`
      INSERT INTO sketch_edit_sessions
        (sketch_id, seq, revision, sealed_after, sealed_through, hidden_at)
        VALUES ('${SKETCH}', 1, '${R1}', NULL, 10, 1),
               ('${SKETCH}', 2, '${R2}', 10, 20, NULL)`);
    expect(await marksFor(AUTHOR)).toEqual(["第 1 回:1", "第 2 回:2"]);
    expect(await marksFor(HOST)).toEqual(["第 2 回:2"]);
    // 台帳から片付いた版は、引っ込めた回のものか分からないので伏せる。
    sqlite.exec(`DELETE FROM gist_revisions WHERE revision = '${R1}'`);
    expect(await marksFor(HOST)).toEqual(["第 2 回:2"]);
  });

  it("台帳から片付いた版と、付け直された版も指せる", async () => {
    submit("c1", R1);
    sqlite.exec(`DELETE FROM gist_revisions WHERE revision = '${R1}'`);
    expect(await marksFor(HOST)).toEqual(["第 1 回:1"]);
    sqlite.exec(`
      INSERT INTO gist_sync_state (gist_id, user_id, synced_revision, updated_at)
        VALUES ('${GIST}', ${AUTHOR}, '${R3}', 0);
      INSERT INTO gist_revision_aliases (gist_id, revision, replaced_by)
        VALUES ('${GIST}', '${R1}', '${R2}')`);
    expect(await marksFor(HOST)).toEqual(["第 1 回:2"]);
  });
});
