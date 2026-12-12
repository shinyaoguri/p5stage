/**
 * スタジオに出した行への感想の読み書き (#535 / ADR 0120)。
 *
 * 誰が読めるか・消せるかは `feedback.ts` の純関数が決めるが、それが D1 から引いた状態に正しく
 * 当たること (所属・見える行・取り下げ・削除・処分) と、ページの件数・消すときの通報の片付けを、
 * Node 同梱の SQLite (`node:sqlite`) に実際のマイグレーションを全部当てて確かめる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import { REPORT_HOLD_THRESHOLD } from "../src/lib/moderation/report";
import {
  decideFeedbackModeration,
  listHiddenTargets,
  listReportedTargets,
  submitFeedbackReport,
} from "../src/lib/moderation/store";
import {
  createFeedback,
  deleteFeedback,
  getFeedbackContext,
  getFeedbackTarget,
  listFeedback,
  type FeedbackContext,
} from "../src/lib/studios/feedback-store";
import { loadStudioPage } from "../src/lib/studios/store";

interface FakeStatement {
  readonly sql: string;
  readonly args: SQLInputValue[];
  bind(...next: SQLInputValue[]): FakeStatement;
  run(): Promise<{ results: never[]; meta: { changes: number } }>;
  all(): Promise<{ results: Record<string, unknown>[] }>;
  first(): Promise<Record<string, unknown> | null>;
}

/** `node:sqlite` を、ここで使う範囲の D1 の形に合わせる。 */
function asD1(sqlite: DatabaseSync): D1Database {
  const allNow = (sql: string, args: SQLInputValue[]) => ({
    results: sqlite
      .prepare(sql)
      .all(...args)
      .map((row) => ({ ...row })),
  });
  const runNow = (sql: string, args: SQLInputValue[]) => {
    const info = sqlite.prepare(sql).run(...args);
    return { results: [] as never[], meta: { changes: Number(info.changes) } };
  };
  const isRead = (sql: string) => /^\s*SELECT/i.test(sql);
  const statement = (sql: string, args: SQLInputValue[]): FakeStatement => ({
    sql,
    args,
    bind: (...next) => statement(sql, next),
    run: () => Promise.resolve(runNow(sql, args)),
    all: () => Promise.resolve(allNow(sql, args)),
    first: () => {
      const row = sqlite.prepare(sql).get(...args);
      return Promise.resolve(row === undefined ? null : { ...row });
    },
  });

  return {
    prepare: (sql: string) => statement(sql, []),
    batch: (statements: FakeStatement[]) => {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((item) =>
          isRead(item.sql)
            ? allNow(item.sql, item.args)
            : runNow(item.sql, item.args)
        );
        sqlite.exec("COMMIT");
        return Promise.resolve(results);
      } catch (error) {
        sqlite.exec("ROLLBACK");
        return Promise.reject(error);
      }
    },
  } as unknown as D1Database;
}

const MIGRATIONS = new URL("../migrations/", import.meta.url);

const STUDIO = "StudioFeedback01";
const COLLECTION = "CollectionOpen01";
const HOSTS_ONLY = "CollectionHosts1";
const HOST = 1;
const MEMBER = 2;
const AUTHOR = 3;
const OUTSIDER = 4;
const MEMBER_C = 5;
const MEMBER_D = 6;
/** AUTHOR がふつうのコレクションに出した公開の作品。 */
const SKETCH = "SketchFeedback01";
/** AUTHOR が主催だけのコレクションに出した作品。 */
const HIDDEN_SKETCH = "SketchFeedback02";
const NOW = 1_800_000_000_000;

let sqlite: DatabaseSync;
let db: D1Database;
/** 書いた時刻。書くたびに進める (同じ時刻だと並びが乱数の ID で決まる)。 */
let clock = NOW;

beforeEach(() => {
  clock = NOW;
  sqlite = new DatabaseSync(":memory:");
  db = asD1(sqlite);
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const name of readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  sqlite.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at) VALUES
       (${HOST}, 'host', NULL, 0, 0),
       (${MEMBER}, 'member', NULL, 0, 0),
       (${AUTHOR}, 'author', NULL, 0, 0),
       (${OUTSIDER}, 'outsider', NULL, 0, 0),
       (${MEMBER_C}, 'member-c', NULL, 0, 0),
       (${MEMBER_D}, 'member-d', NULL, 0, 0)`
  );
  // URL を知る人にも見せるスタジオ (非所属者にも公開作品の行は見える)。
  sqlite.exec(
    `INSERT INTO studios (id, owner_id, title, description, invite_token, visibility, created_at, updated_at)
     VALUES ('${STUDIO}', ${HOST}, '勉強会', '', 'token', 'unlisted', 0, 0)`
  );
  sqlite.exec(
    `INSERT INTO studio_members (studio_id, user_id, role, joined_at, display_name) VALUES
       ('${STUDIO}', ${HOST}, 'host', 1, NULL),
       ('${STUDIO}', ${MEMBER}, 'member', 2, NULL),
       ('${STUDIO}', ${AUTHOR}, 'member', 3, '作者さん'),
       ('${STUDIO}', ${MEMBER_C}, 'member', 4, NULL),
       ('${STUDIO}', ${MEMBER_D}, 'member', 5, NULL)`
  );
  sqlite.exec(
    `INSERT INTO studio_collections
       (id, studio_id, title, description, position, draft, hosts_only, created_at, updated_at)
     VALUES ('${COLLECTION}', '${STUDIO}', '第 1 回', '', 0, 0, 0, 0, 0),
            ('${HOSTS_ONLY}', '${STUDIO}', '主催だけ', '', 1, 0, 1, 0, 0)`
  );
  for (const [id, collection] of [
    [SKETCH, COLLECTION],
    [HIDDEN_SKETCH, HOSTS_ONLY],
  ] as const) {
    sqlite.exec(
      `INSERT INTO sketches (id, owner_id, gist_id, title, visibility, current_revision, created_at, updated_at)
       VALUES ('${id}', ${AUTHOR}, 'gist-${id}', '${id}', 'public', 'rev1', 0, 0)`
    );
    sqlite.exec(
      `INSERT INTO studio_entries (collection_id, sketch_id, added_by, added_at, added_revision, kind)
       VALUES ('${collection}', '${id}', ${AUTHOR}, 10, 'rev1', 'entry')`
    );
  }
});

async function context(
  viewerId: number,
  sketchId = SKETCH,
  collectionId = COLLECTION
): Promise<FeedbackContext> {
  const found = await getFeedbackContext(
    db,
    STUDIO,
    collectionId,
    sketchId,
    viewerId
  );
  if (found === null) throw new Error("文脈が無い");
  return found;
}

async function write(
  viewerId: number,
  body: string,
  sketchId = SKETCH,
  collectionId = COLLECTION
): Promise<string> {
  const item = await createFeedback(
    db,
    await context(viewerId, sketchId, collectionId),
    body,
    ++clock
  );
  if (item === null) throw new Error("書けない");
  return item.id;
}

async function bodies(viewerId: number, sketchId = SKETCH): Promise<string[]> {
  const items = await listFeedback(
    db,
    await context(
      viewerId,
      sketchId,
      sketchId === SKETCH ? COLLECTION : HOSTS_ONLY
    )
  );
  return items.map((item) => item.body);
}

describe("読み書きの範囲", () => {
  it("所属者が書いた感想を、ほかの所属者が読める", async () => {
    await write(MEMBER, "動きが気持ちいい");
    expect(await bodies(HOST)).toEqual(["動きが気持ちいい"]);
    expect(await bodies(AUTHOR)).toEqual(["動きが気持ちいい"]);
  });

  it("非所属者は、行が見える外に開いたスタジオでも読めない・書けない", async () => {
    await write(MEMBER, "所属者の間だけ");
    const outsider = await context(OUTSIDER);
    expect(outsider.access).toEqual({ read: false, write: false });
    expect(await listFeedback(db, outsider)).toEqual([]);
    expect(await createFeedback(db, outsider, "外から", NOW)).toBeNull();
    expect(
      sqlite.prepare("SELECT COUNT(*) AS n FROM studio_feedback").get()?.n
    ).toBe(1);
  });

  it("主催だけのコレクションのメンバーの行は、主催と出した本人だけが読み書きできる", async () => {
    expect((await context(MEMBER, HIDDEN_SKETCH, HOSTS_ONLY)).access.read).toBe(
      false
    );
    await write(HOST, "主催から本人へ", HIDDEN_SKETCH, HOSTS_ONLY);
    expect(await bodies(AUTHOR, HIDDEN_SKETCH)).toEqual(["主催から本人へ"]);
  });

  it("受付を閉じたスタジオでは読めるが書けない", async () => {
    await write(MEMBER, "閉じる前");
    sqlite.exec(`UPDATE studios SET archived_at = 1 WHERE id = '${STUDIO}'`);
    const closed = await context(MEMBER);
    expect(closed.access).toEqual({ read: true, write: false });
    expect(await createFeedback(db, closed, "閉じた後", NOW)).toBeNull();
    expect(await bodies(MEMBER)).toEqual(["閉じる前"]);
  });

  it("取り下げた行には文脈が無く、出し直すと感想が戻る", async () => {
    await write(MEMBER, "残る感想");
    sqlite.exec(
      `DELETE FROM studio_entries WHERE collection_id = '${COLLECTION}' AND sketch_id = '${SKETCH}'`
    );
    expect(
      await getFeedbackContext(db, STUDIO, COLLECTION, SKETCH, MEMBER)
    ).toBeNull();
    sqlite.exec(
      `INSERT INTO studio_entries (collection_id, sketch_id, added_by, added_at, added_revision, kind)
       VALUES ('${COLLECTION}', '${SKETCH}', ${AUTHOR}, 20, 'rev1', 'entry')`
    );
    expect(await bodies(MEMBER)).toEqual(["残る感想"]);
  });

  it("削除した作品の行には文脈が無い", async () => {
    sqlite.exec(`UPDATE sketches SET deleted_at = 1 WHERE id = '${SKETCH}'`);
    expect(
      await getFeedbackContext(db, STUDIO, COLLECTION, SKETCH, MEMBER)
    ).toBeNull();
  });

  it("別のスタジオの ID では引けない", async () => {
    expect(
      await getFeedbackContext(db, "OtherStudio00001", COLLECTION, SKETCH, HOST)
    ).toBeNull();
  });
});

describe("一覧の 1 件", () => {
  it("書いた人の呼び方・書いた時点の版・できる操作を返す", async () => {
    await write(AUTHOR, "自分の作品への覚え書き");
    // 作者が直して版が進んだ後に、別の人が書く。
    sqlite.exec(
      `UPDATE sketches SET current_revision = 'rev2' WHERE id = '${SKETCH}'`
    );
    await write(MEMBER, "新しい版も見た");

    const items = await listFeedback(db, await context(MEMBER));
    expect(items).toMatchObject([
      {
        body: "自分の作品への覚え書き",
        authorLabel: "作者さん @author",
        revisionPath: `/@author/${SKETCH}?rev=rev1`,
        own: false,
        deletable: false,
        reportable: true,
        held: false,
      },
      {
        body: "新しい版も見た",
        authorLabel: "@member",
        revisionPath: null,
        own: true,
        deletable: true,
        reportable: false,
      },
    ]);
  });

  it("主催はほかの人の感想も消せる", async () => {
    await write(MEMBER, "a");
    const [item] = await listFeedback(db, await context(HOST));
    expect(item).toMatchObject({ deletable: true, reportable: true });
  });
});

describe("deleteFeedback", () => {
  it("行を消し、その感想の未処理の通報だけを片付ける", async () => {
    const target = await write(MEMBER, "消す感想");
    const other = await write(MEMBER, "残す感想");
    for (const id of [target, other]) {
      await submitFeedbackReport(
        db,
        id,
        MEMBER_C,
        { reason: "harassment", note: null },
        REPORT_HOLD_THRESHOLD,
        NOW
      );
    }
    expect(await deleteFeedback(db, STUDIO, target, NOW + 1)).toBe(true);
    expect(await bodies(HOST)).toEqual(["残す感想"]);
    const open = sqlite
      .prepare(
        "SELECT target_id FROM reports WHERE target_type = 'feedback' AND resolved_at IS NULL"
      )
      .all()
      .map((row) => row.target_id);
    expect(open).toEqual([other]);
    // 2 度目は無い。
    expect(await deleteFeedback(db, STUDIO, target, NOW + 2)).toBe(false);
  });

  it("別のスタジオの ID では消せない", async () => {
    const id = await write(MEMBER, "a");
    expect(await deleteFeedback(db, "OtherStudio00001", id, NOW)).toBe(false);
  });

  it("感想 ID から書いた人と文脈を引く (取り下げ中は引けない)", async () => {
    const id = await write(MEMBER, "a");
    expect(await getFeedbackTarget(db, STUDIO, id, HOST)).toMatchObject({
      authorId: MEMBER,
      held: false,
      context: { role: "host", access: { read: true } },
    });
    sqlite.exec(`DELETE FROM studio_entries WHERE sketch_id = '${SKETCH}'`);
    expect(await getFeedbackTarget(db, STUDIO, id, HOST)).toBeNull();
  });
});

describe("通報と処分 (ADR 0120 決定 6)", () => {
  async function reportBy(reporters: readonly number[], id: string) {
    for (const reporter of reporters) {
      await submitFeedbackReport(
        db,
        id,
        reporter,
        { reason: "harassment", note: null },
        REPORT_HOLD_THRESHOLD,
        NOW
      );
    }
  }

  it("別々の 3 人の通報で仮に処分し、書いた本人以外に見せない", async () => {
    const id = await write(AUTHOR, "問題の感想");
    await reportBy([HOST, MEMBER], id);
    expect(await bodies(MEMBER)).toEqual(["問題の感想"]);
    await reportBy([MEMBER_C], id);
    expect(await bodies(MEMBER)).toEqual([]);
    expect(await bodies(HOST)).toEqual([]);
    const own = await listFeedback(db, await context(AUTHOR));
    expect(own).toMatchObject([{ body: "問題の感想", held: true }]);
  });

  it("管理画面に本文とスタジオの題を出し、運営が戻すと見えるようになる", async () => {
    const id = await write(AUTHOR, "全文を運営に");
    await reportBy([MEMBER], id);
    const [listed] = await listReportedTargets(db);
    expect(listed).toMatchObject({
      targetType: "feedback",
      targetId: id,
      title: "勉強会",
      ownerLogin: "author",
      body: "全文を運営に",
      studioId: STUDIO,
      hold: null,
    });

    expect(await decideFeedbackModeration(db, id, "hidden", NOW)).toBe(true);
    expect(await bodies(MEMBER)).toEqual([]);
    expect(await listHiddenTargets(db)).toEqual([
      {
        targetType: "feedback",
        targetId: id,
        title: "勉強会",
        ownerLogin: "author",
        body: "全文を運営に",
      },
    ]);

    expect(await decideFeedbackModeration(db, id, null, NOW)).toBe(true);
    expect(await bodies(MEMBER)).toEqual(["全文を運営に"]);
  });

  it("作品・スタジオの通報と、ID が同じ文字列でも数え合わない", async () => {
    const id = await write(AUTHOR, "a");
    for (const reporter of [HOST, MEMBER, MEMBER_C]) {
      sqlite
        .prepare(
          `INSERT INTO reports (target_type, target_id, reporter_id, reason, created_at)
           VALUES ('sketch', ?, ?, 'spam', 0)`
        )
        .run(id, reporter);
    }
    await reportBy([MEMBER_D], id);
    expect(await bodies(MEMBER)).toEqual(["a"]);
  });
});

describe("loadStudioPage の件数", () => {
  async function counts(viewerId: number | null) {
    const page = await loadStudioPage(db, STUDIO, viewerId);
    return (page?.collections ?? []).flatMap((collection) =>
      collection.entries.map((entry) => [entry.sketch.id, entry.feedbackCount])
    );
  }

  it("所属者には処分中を除いた件数、非所属者には null を返す", async () => {
    await write(MEMBER, "a");
    const held = await write(HOST, "b");
    await write(HOST, "c", HIDDEN_SKETCH, HOSTS_ONLY);
    await decideFeedbackModeration(db, held, "hidden", NOW);

    expect(await counts(MEMBER)).toEqual([[SKETCH, 1]]);
    expect(await counts(HOST)).toEqual([
      [SKETCH, 1],
      [HIDDEN_SKETCH, 1],
    ]);
    // 非所属者にも公開作品の行は見えるが、感想の件数は出さない。
    expect(await counts(OUTSIDER)).toEqual([[SKETCH, null]]);
    expect(await counts(null)).toEqual([[SKETCH, null]]);
  });
});
