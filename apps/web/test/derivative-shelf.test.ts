/**
 * トップページの「派生が続いている作品」の棚 (#454 / ADR 0146)。
 *
 * 約束は 4 つ。
 *
 * - 数えるのは、直近 30 日に作られた一覧に載る派生の**作者の数**。件数でも、元の作品の作者
 *   自身の派生でもない
 * - 棚に並ぶのは、元の作品も派生も一覧に載る作品だけ (限定公開の存在を漏らさない — ADR 0011)
 * - 同じ作者の元の作品は 1 つまで。行が `MIN_DERIVATIVE_ROWS` に満たなければ棚ごと出さない
 * - 並びは毎回同じ
 *
 * 条件は SQL の中にあるので、`listed-sketches.test.ts` と同じく Node 同梱の SQLite に全部の
 * マイグレーションを当てて本物の文を流す。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DERIVATIVE_ROW_COUNT,
  DERIVATIVE_WINDOW_MS,
  DERIVATIVES_PER_ROW,
  loadDerivativeShelf,
  MIN_DERIVATIVE_ROWS,
  pickDerivativeShelf,
} from "../src/lib/home/derivative-shelf";
import type { SketchWithOwner } from "../src/lib/sketches/sketch";

vi.mock("cloudflare:workers", () => ({ env: {} }));

const MIGRATIONS = new URL("../migrations/", import.meta.url);

/** 流した文を覚えておく (`EXPLAIN QUERY PLAN` に回すため)。 */
let prepared: { sql: string; args: SQLInputValue[] }[] = [];

/** `node:sqlite` を、ここで使う範囲の D1 の形に合わせる。 */
function asD1(sqlite: DatabaseSync): D1Database {
  const statement = (sql: string, args: SQLInputValue[]) => ({
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    all: () => {
      prepared.push({ sql, args });
      return Promise.resolve({ results: sqlite.prepare(sql).all(...args) });
    },
  });
  return {
    prepare: (sql: string) => statement(sql, []),
  } as unknown as D1Database;
}

const NOW = 100 * DERIVATIVE_WINDOW_MS;
const SINCE = NOW - DERIVATIVE_WINDOW_MS;

/** 派生する人たち。元の作品の作者 (`ORIGINAL_AUTHORS`) とは別。 */
const [ANN, BEN, CAT, DAN, EVE] = [1, 2, 3, 4, 5] as const;
const ORIGINAL_AUTHORS = [11, 12, 13, 14, 15] as const;

interface Seed {
  readonly owner: number;
  readonly from?: string;
  readonly createdAt?: number;
  readonly updatedAt?: number;
  readonly visibility?: "public" | "unlisted";
  readonly unsaved?: boolean;
  readonly frozen?: boolean;
  readonly deleted?: boolean;
  readonly hold?: "template" | "unchanged_fork";
  readonly moderation?: "pending" | "hidden";
}

let sqlite: DatabaseSync;
let db: D1Database;

function insert(id: string, seed: Seed): void {
  const revision = seed.unsaved === true ? null : "rev1";
  const createdAt = seed.createdAt ?? NOW - 1000;
  sqlite
    .prepare(
      `INSERT INTO sketches
         (id, owner_id, gist_id, title, visibility, created_at, updated_at,
          current_revision, published_revision, gist_deleted_at, deleted_at,
          forked_from_sketch_id, listing_hold, published_listing_hold,
          moderation_hold)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      seed.owner,
      `gist-${id}`,
      id,
      seed.visibility ?? "public",
      createdAt,
      seed.updatedAt ?? createdAt,
      revision,
      revision,
      seed.frozen === true ? 1 : null,
      seed.deleted === true ? 1 : null,
      seed.from ?? null,
      seed.hold ?? null,
      seed.hold ?? null,
      seed.moderation ?? null
    );
}

/** 元の作品を置き、渡した人たちに 1 つずつ派生させる (後の人ほど新しい)。 */
function insertOriginal(
  id: string,
  owner: number,
  derivers: readonly number[],
  seed: Partial<Seed> = {}
): void {
  insert(id, { owner, createdAt: 0, ...seed });
  derivers.forEach((deriver, index) => {
    insert(`${id}-${String(deriver)}`, {
      owner: deriver,
      from: id,
      createdAt: NOW - 1000 + index,
    });
  });
}

/** 棚を出すのに足りる 2 行。見たい 1 行を足して 3 行にする。 */
function insertOthers(): void {
  insertOriginal("other1", ORIGINAL_AUTHORS[3], [ANN, BEN]);
  insertOriginal("other2", ORIGINAL_AUTHORS[4], [ANN, BEN]);
}

/** 棚を「元の作品: 派生」の組で読む。 */
async function shelf(): Promise<[string, string[]][] | null> {
  const rows = await loadDerivativeShelf(db, NOW, null, true);
  return (
    rows?.map((row) => [
      row.original.id,
      row.derivatives.map(({ work }) => work.id),
    ]) ?? null
  );
}

async function originals(): Promise<string[] | null> {
  return (await shelf())?.map(([id]) => id) ?? null;
}

beforeEach(() => {
  prepared = [];
  sqlite = new DatabaseSync(":memory:");
  db = asD1(sqlite);
  for (const name of readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  for (const id of [ANN, BEN, CAT, DAN, EVE, ...ORIGINAL_AUTHORS]) {
    sqlite
      .prepare(
        `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
         VALUES (?, ?, NULL, 0, 0)`
      )
      .run(id, `user-${String(id)}`);
  }
});

describe("並べ方", () => {
  it("派生した作者の多い順に、元の作品と新しい順の派生を並べる", async () => {
    insertOriginal("two", ORIGINAL_AUTHORS[0], [ANN, BEN]);
    insertOriginal("four", ORIGINAL_AUTHORS[1], [ANN, BEN, CAT, DAN]);
    insertOriginal("three", ORIGINAL_AUTHORS[2], [ANN, BEN, CAT]);

    expect(await shelf()).toEqual([
      // 派生は新しい方から `DERIVATIVES_PER_ROW` 件。
      ["four", ["four-4", "four-3", "four-2"]],
      ["three", ["three-3", "three-2", "three-1"]],
      ["two", ["two-2", "two-1"]],
    ]);
    expect(DERIVATIVES_PER_ROW).toBe(3);
  });

  it("1 人の連投では上がらず、行に並ぶのもその人の最新の 1 つだけ", async () => {
    insertOriginal("spammed", ORIGINAL_AUTHORS[0], [ANN, BEN]);
    for (let n = 0; n < 5; n += 1) {
      insert(`spam${String(n)}`, {
        owner: ANN,
        from: "spammed",
        createdAt: NOW - 100 + n,
      });
    }
    insertOriginal("three", ORIGINAL_AUTHORS[1], [ANN, BEN, CAT]);
    insertOriginal("two", ORIGINAL_AUTHORS[2], [ANN, BEN]);

    expect(await shelf()).toEqual([
      ["three", ["three-3", "three-2", "three-1"]],
      ["spammed", ["spam4", "spammed-2"]],
      ["two", ["two-2", "two-1"]],
    ]);
  });

  it("同数なら最後に派生されたのが新しい順、それも同じなら ID の大きい順", async () => {
    insertOriginal("tieA", ORIGINAL_AUTHORS[0], [ANN, BEN]);
    insertOriginal("tieB", ORIGINAL_AUTHORS[1], [ANN, BEN]);
    insertOriginal("late", ORIGINAL_AUTHORS[2], [ANN]);
    insert("late-2", { owner: BEN, from: "late", createdAt: NOW - 1 });

    expect(await originals()).toEqual(["late", "tieB", "tieA"]);
  });

  it("同じ作者の元の作品は、いちばん多くの人に派生された 1 つだけ", async () => {
    insertOriginal("mine3", ORIGINAL_AUTHORS[0], [ANN, BEN, CAT]);
    insertOriginal("mine4", ORIGINAL_AUTHORS[0], [ANN, BEN, CAT, DAN]);
    insertOthers();

    expect(await originals()).toEqual(["mine4", "other2", "other1"]);
  });

  it("行は DERIVATIVE_ROW_COUNT まで。1 人の作品が多くても、ほかの人の行を押し出さない", async () => {
    for (let n = 0; n < DERIVATIVE_ROW_COUNT + 1; n += 1) {
      insertOriginal(`mine${String(n)}`, ORIGINAL_AUTHORS[0], [ANN, BEN, CAT]);
    }
    insertOriginal("b", ORIGINAL_AUTHORS[1], [ANN, BEN]);
    insertOriginal("c", ORIGINAL_AUTHORS[2], [ANN, BEN]);
    insertOthers();

    expect(await originals()).toEqual(["mine4", "other2", "other1", "c"]);
  });
});

describe("その先の派生", () => {
  const nexts = async () =>
    (await loadDerivativeShelf(db, NOW, null, true))
      ?.find((row) => row.original.id === "target")
      ?.derivatives.map(({ work, next }) => [work.id, next?.work.id ?? null]);

  it("派生ごとに、ほかの人が続けた最新の 1 件を添える", async () => {
    insertOthers();
    insertOriginal("target", ORIGINAL_AUTHORS[0], [ANN, BEN]);
    insert("old", { owner: CAT, from: "target-1", createdAt: NOW - 20 });
    insert("new", { owner: DAN, from: "target-1", createdAt: NOW - 10 });
    // 自分の作品の続きと、見えない続きは添えない。
    insert("own", { owner: BEN, from: "target-2" });
    insert("hidden", {
      owner: CAT,
      from: "target-2",
      visibility: "unlisted",
    });

    expect(await nexts()).toEqual([
      ["target-2", null],
      ["target-1", "new"],
    ]);
  });
});

describe("棚を出す条件", () => {
  it("2 人以上に派生された作品が 3 つに満たなければ出さない (ちょうど 3 つなら出す)", async () => {
    expect(MIN_DERIVATIVE_ROWS).toBe(3);
    insertOthers();
    insertOriginal("lonely", ORIGINAL_AUTHORS[0], [ANN]);
    expect(await shelf()).toBeNull();

    insert("lonely-2", { owner: BEN, from: "lonely" });
    expect(await originals()).toContain("lonely");
  });

  it("同じ作者の作品だけで 3 つあっても出さない", async () => {
    for (const id of ["a", "b", "c"]) {
      insertOriginal(id, ORIGINAL_AUTHORS[0], [ANN, BEN]);
    }
    expect(await shelf()).toBeNull();
  });

  it("作品が無ければ出さない", async () => {
    expect(await shelf()).toBeNull();
  });
});

describe("数えない派生", () => {
  it.each<[string, Partial<Seed>]>([
    ["元の作品の作者自身", { owner: ORIGINAL_AUTHORS[0] }],
    ["限定公開", { visibility: "unlisted" }],
    ["未保存", { unsaved: true }],
    ["凍結", { frozen: true }],
    ["削除", { deleted: true }],
    ["派生元のまま", { hold: "unchanged_fork" }],
    ["雛形のまま", { hold: "template" }],
    ["運営が仮に外した", { moderation: "pending" }],
    ["運営が外した", { moderation: "hidden" }],
    ["30 日より前に作られた", { createdAt: SINCE - 1, updatedAt: NOW }],
  ])("%s の派生は数えず、行にも並べない", async (_, seed) => {
    insertOthers();
    insertOriginal("target", ORIGINAL_AUTHORS[0], [ANN]);
    insert("extra", { owner: BEN, from: "target", ...seed });
    // 数えれば 2 人目になって 3 行目ができる。
    expect(await shelf()).toBeNull();

    // ほかの 2 人で行ができても、派生の並びに混ざらない。
    insert("third", { owner: CAT, from: "target", createdAt: NOW - 2000 });
    expect(Object.fromEntries((await shelf()) ?? [])["target"]).toEqual([
      "target-1",
      "third",
    ]);
  });

  it("ちょうど 30 日前に作られた派生は数える", async () => {
    insertOthers();
    insertOriginal("edge", ORIGINAL_AUTHORS[0], [ANN]);
    insert("edge-2", { owner: BEN, from: "edge", createdAt: SINCE });

    expect(Object.fromEntries((await shelf()) ?? [])["edge"]).toEqual([
      "edge-1",
      "edge-2",
    ]);
  });
});

describe("並べない元の作品", () => {
  it.each<[string, Partial<Seed>]>([
    ["限定公開", { visibility: "unlisted" }],
    ["未保存", { unsaved: true }],
    ["凍結", { frozen: true }],
    ["削除", { deleted: true }],
    ["雛形のまま", { hold: "template" }],
    ["運営が外した", { moderation: "hidden" }],
  ])("%s の作品は、何人に派生されても並べない", async (_, seed) => {
    insertOriginal("hidden", ORIGINAL_AUTHORS[0], [ANN, BEN, CAT], seed);
    insertOthers();
    expect(await shelf()).toBeNull();

    insertOriginal("shown", ORIGINAL_AUTHORS[0], [ANN, BEN]);
    expect(await originals()).toEqual(["shown", "other2", "other1"]);
  });
});

describe("pickDerivativeShelf", () => {
  const sketch = (id: string, from: string | null = null) =>
    ({ id, forkedFromSketchId: from }) as SketchWithOwner;

  it("引いている間に派生が外れて 2 人に満たなくなった行は落とし、足りなければ null", () => {
    const works = ["a", "b", "c"].map((id) => sketch(id));
    const derivatives = ["a", "b", "c"].flatMap((id) => [
      sketch(`${id}1`, id),
      sketch(`${id}2`, id),
    ]);

    expect(
      pickDerivativeShelf(works, derivatives)?.map((row) => row.original.id)
    ).toEqual(["a", "b", "c"]);
    expect(pickDerivativeShelf(works, derivatives.slice(1))).toBeNull();
  });
});

describe("読む量", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function plan(index: number): string[] {
    const query = prepared[index];
    if (query === undefined) throw new Error("問い合わせが流れていません");
    return sqlite
      .prepare(`EXPLAIN QUERY PLAN ${query.sql}`)
      .all(...query.args)
      .map((row) => String(row.detail));
  }

  it("3 回の問い合わせで引き、作品の表は索引の範囲でだけ読む", async () => {
    insertOriginal("a", ORIGINAL_AUTHORS[0], [ANN, BEN]);
    insertOthers();
    await shelf();

    expect(prepared).toHaveLength(3);
    expect(plan(0)).toContain(
      "SEARCH d USING INDEX sketches_public (visibility=? AND updated_at>?)"
    );
    expect(plan(1)).toContain(
      "SEARCH d USING INDEX sketches_forked_from (forked_from_sketch_id=? AND updated_at>?)"
    );
    for (const index of [0, 1, 2]) {
      expect(plan(index).filter((line) => /^SCAN [dosu]\b/.test(line))).toEqual(
        []
      );
    }
  });

  it("棚を出さない結果も共有し、開くたびに集計しない", async () => {
    const stored = new Map<string, Response>();
    vi.stubGlobal("caches", {
      default: {
        match: (key: Request) => Promise.resolve(stored.get(key.url)?.clone()),
        put: (key: Request, value: Response) => {
          stored.set(key.url, value);
          return Promise.resolve();
        },
      },
    });

    expect(await shelf()).toBeNull();
    expect(prepared).toHaveLength(1);
    expect(await shelf()).toBeNull();
    expect(prepared).toHaveLength(1);
  });
});
