/**
 * 作品の系譜 (#1372 / ADR 0146)。
 *
 * 約束は 3 つ。**見えない作品の所で木を切り、その先も手前もつながない**こと、どの作品から見ても
 * 同じ元の作品から描くこと、大きな木でも見ている作品への道が残ること。条件は SQL の中にあるので、
 * Node 同梱の SQLite に全部のマイグレーションを当てて本物の文を流す。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  loadSketchLineage,
  SKETCH_LINEAGE_DEPTH,
  SKETCH_LINEAGE_LIMIT,
  type LineageBranch,
} from "../src/lib/sketches/lineage";

const MIGRATIONS = new URL("../migrations/", import.meta.url);

let prepared: { sql: string; args: SQLInputValue[] }[] = [];
let sqlite: DatabaseSync;
let db: D1Database;
let clock = 0;

function asD1(database: DatabaseSync): D1Database {
  const statement = (sql: string, args: SQLInputValue[]) => ({
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    all: () => {
      prepared.push({ sql, args });
      return Promise.resolve({ results: database.prepare(sql).all(...args) });
    },
  });
  return {
    prepare: (sql: string) => statement(sql, []),
  } as unknown as D1Database;
}

interface Seed {
  readonly visibility?: "public" | "unlisted";
  readonly unsaved?: boolean;
  readonly frozen?: boolean;
  readonly deleted?: boolean;
  readonly hold?: "template" | "unchanged_fork";
  readonly moderation?: "pending" | "hidden";
}

/** 作品を置く。後に置いたものほど新しい。 */
function insert(id: string, from: string | null = null, seed: Seed = {}): void {
  const revision = seed.unsaved === true ? null : "rev1";
  clock += 1;
  sqlite
    .prepare(
      `INSERT INTO sketches
         (id, owner_id, gist_id, title, visibility, created_at, updated_at,
          current_revision, published_revision, gist_deleted_at, deleted_at,
          forked_from_sketch_id, listing_hold, published_listing_hold,
          moderation_hold)
       VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      `gist-${id}`,
      id,
      seed.visibility ?? "public",
      clock,
      clock,
      revision,
      revision,
      seed.frozen === true ? 1 : null,
      seed.deleted === true ? 1 : null,
      from,
      seed.hold ?? null,
      seed.hold ?? null,
      seed.moderation ?? null
    );
}

/** 木を `a(b(c),d)` の形で読む。 */
function read({ work, children }: LineageBranch): string {
  const rest = children.map(read).join(",");
  return rest === "" ? work.card.id : `${work.card.id}(${rest})`;
}

async function tree(id: string): Promise<string | null> {
  const lineage = await loadSketchLineage(db, id, null, true);
  return lineage === null ? null : read(lineage.root);
}

beforeEach(() => {
  prepared = [];
  clock = 0;
  sqlite = new DatabaseSync(":memory:");
  db = asD1(sqlite);
  for (const name of readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  sqlite.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
     VALUES (1, 'author', NULL, 0, 0)`
  );
});

describe("線に添える一言", () => {
  it("派生に書いた「何を変えたか」が付く。元の作品に見せる作品には付けない", async () => {
    insert("hidden", null, { visibility: "unlisted" });
    insert("root", "hidden");
    insert("a", "root");
    insert("b", "root");
    sqlite.exec(`UPDATE sketches SET remix_note = '色を青に' WHERE id != 'b'`);
    const lineage = await loadSketchLineage(db, "a", null, true);
    expect(lineage?.root.work.note).toBe("");
    expect(
      lineage?.root.children.map(({ work }) => [work.card.id, work.note])
    ).toEqual([
      ["a", "色を青に"],
      ["b", ""],
    ]);
  });
});

describe("木の形", () => {
  it("どの作品から見ても、元の作品からの枝分かれを古い順に描く", async () => {
    insert("root");
    insert("a", "root");
    insert("b", "root");
    insert("a1", "a");
    insert("a2", "a");
    insert("a1x", "a1");

    for (const id of ["root", "a", "b", "a2", "a1x"]) {
      expect(await tree(id), id).toBe("root(a(a1(a1x),a2),b)");
    }
  });

  it("元の作品も派生も無い作品と、無い作品には系譜が無い", async () => {
    insert("alone");
    expect(await tree("alone")).toBeNull();
    expect(await tree("missing")).toBeNull();
  });

  it("派生した時刻は派生にだけ付ける", async () => {
    insert("root");
    insert("a", "root");
    const lineage = await loadSketchLineage(db, "a", null, true);
    expect(lineage?.root.work.derivedAt).toBeNull();
    expect(lineage?.root.children[0]?.work.derivedAt).toBe(2);
    expect(lineage?.fromHidden).toBe(false);
    expect(lineage?.truncated).toBe(false);
  });
});

describe("見えない作品", () => {
  const HIDDEN: [string, Seed][] = [
    ["限定公開", { visibility: "unlisted" }],
    ["未保存", { unsaved: true }],
    ["凍結", { frozen: true }],
    ["削除", { deleted: true }],
    ["運営が仮に外した", { moderation: "pending" }],
    ["運営が外した", { moderation: "hidden" }],
  ];

  it.each(HIDDEN)(
    "%s の作品は、上からも下からもつながない",
    async (_, seed) => {
      insert("root");
      insert("shown", "root");
      insert("secret", "root", seed);
      insert("child", "secret");
      insert("grandchild", "child");

      expect(await tree("root")).toBe("root(shown)");
      expect(await tree("grandchild")).toBe("child(grandchild)");
      const lineage = await loadSketchLineage(db, "child", null, true);
      expect(lineage?.fromHidden).toBe(true);
    }
  );

  it("見えない派生しか無い作品には、系譜が無い", async () => {
    insert("root");
    insert("secret", "root", { visibility: "unlisted" });
    expect(await tree("root")).toBeNull();
  });

  it("見ている作品が限定公開なら、自分だけは出す (URL を知って開いている)", async () => {
    insert("root");
    insert("secret", "root", { visibility: "unlisted" });
    insert("other", "root", { visibility: "unlisted" });
    expect(await tree("secret")).toBe("root(secret)");
  });

  it("派生元のままの作品は、続きがあるときと、見ているときだけ出す", async () => {
    insert("root");
    insert("idle", "root", { hold: "unchanged_fork" });
    insert("bridge", "root", { hold: "unchanged_fork" });
    insert("next", "bridge");

    expect(await tree("root")).toBe("root(bridge(next))");
    expect(await tree("idle")).toBe("root(idle,bridge(next))");
  });
});

describe("大きな木", () => {
  it("上限を超えたら新しい派生を残し、省いたことを伝える", async () => {
    insert("root");
    for (let n = 0; n <= SKETCH_LINEAGE_LIMIT; n += 1) {
      insert(`d${String(n)}`, "root");
    }
    const lineage = await loadSketchLineage(db, "root", null, true);
    expect(lineage?.truncated).toBe(true);
    const ids = lineage?.root.children.map(({ work }) => work.card.id) ?? [];
    expect(ids).toHaveLength(SKETCH_LINEAGE_LIMIT);
    expect(ids).not.toContain("d0");
    // 省かれる作品も、自分のページでは出る。
    expect(await tree("d0")).toMatch(/^root\(d0,/);
  });

  it("世代が上限より深くても、見ている作品までの道は残る", async () => {
    insert("g0");
    const last = SKETCH_LINEAGE_DEPTH * 2;
    for (let n = 1; n <= last; n += 1) {
      insert(`g${String(n)}`, `g${String(n - 1)}`);
    }
    for (const n of [0, SKETCH_LINEAGE_DEPTH, last]) {
      const lineage = await loadSketchLineage(db, `g${String(n)}`, null, true);
      expect(read(lineage!.root).split("("), String(n)).toContain(
        `g${String(n)}${n === last ? ")".repeat(SKETCH_LINEAGE_DEPTH) : ""}`
      );
      expect(lineage?.truncated).toBe(true);
      expect(lineage?.fromHidden).toBe(false);
    }
  });
});

it("派生は索引で引き、作品の表を頭から読まない", async () => {
  insert("root");
  insert("a", "root");
  await tree("a");

  for (const { sql, args } of prepared) {
    const plan = sqlite
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all(...args)
      .map((row) => String(row.detail));
    expect(plan.filter((line) => /^SCAN s\b/.test(line))).toEqual([]);
    if (sql.includes("down(")) {
      expect(
        plan.filter((line) =>
          line.startsWith("SEARCH s USING INDEX sketches_forked_from")
        )
      ).toHaveLength(2);
    }
  }
});
