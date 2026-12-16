/**
 * 素材の参照 (`blob_refs`) を続く版で共用した台帳を、読み出し・片付け・削除・回収が正しく
 * 扱うか (#910 / ADR 0145)。
 *
 * 素材の組み合わせが直前の版と同じ版は行を書かず、行を持つ版 (持ち主) を
 * `gist_revisions.refs_revision` で指す。共用する書き込みはまだ無いので、共用した台帳は
 * ここで作る。**同じ保存の並びを、共用なしの台帳と共用した台帳の 2 つに書き、同じ操作の後に
 * 同じ素材の集合が引けること**を突き合わせる。約束は次のとおり。
 *
 * - どの版の参照も、持ち主を 1 回引けば共用なしと同じ集合になる
 * - 持ち主の版を片付けても、使っている版が残る間は参照の行が残る。使う版が無くなれば消える
 * - 凍結した作品 (`gist_blobs` を落とす) でも、止めた版の素材は孤児にならない
 * - 作品の削除と孤児の Gist の回収は、ほかの作品の参照に触らない
 *
 * SQL の中にある性質なので、Node 同梱の SQLite に実際のマイグレーションをすべて当てて、
 * 本物の文を流して確かめる (`gist-blobs.test.ts` と同じ形)。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { describe, expect, it, vi } from "vitest";

import {
  forgetBlob,
  markOrphanBlobs,
  recordRefs,
  sketchesUsingBlob,
  unmarkRevivedBlobs,
} from "../src/lib/assets/store";
import { forgetOrphanGist } from "../src/lib/sketches/orphan-gists";
import { retainRevisions } from "../src/lib/sketches/revision-retention";
import { REVISION_RETENTION } from "../src/lib/sketches/revision-view";
import { deleteSketch } from "../src/lib/sketches/store";

vi.mock("cloudflare:workers", () => ({ env: {} }));

const MIGRATIONS = new URL("../migrations/", import.meta.url);
const OWNER = 7;
const NOW = 1_800_000_000_000;

interface Statement {
  readonly sql: string;
  readonly args: SQLInputValue[];
}

/** 版の SHA。n が大きいほど新しい。 */
const rev = (n: number) => `rev${String(n).padStart(4, "0")}`;
const asset = (n: number) => `asset${String(n).padStart(2, "0")}`;
const assets = (count: number, from = 0) =>
  Array.from({ length: count }, (_, index) => asset(from + index));

/** 台帳 1 つ。`shared` なら、素材の組み合わせが続く版の参照を共用して書く。 */
class Ledger {
  readonly sqlite = new DatabaseSync(":memory:");
  readonly db: D1Database;
  /** batch で送った文 (実行計画を見るのに使う)。 */
  readonly batched: Statement[] = [];
  failNextBatch = false;
  /** R2 の削除の最中に走らせる処理 (片付けの最中の保存を模す)。 */
  onDelete: (() => void) | null = null;

  constructor(readonly shared: boolean) {
    for (const name of readdirSync(MIGRATIONS)
      .filter((file) => file.endsWith(".sql"))
      .sort()) {
      this.sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
    }
    // スタジオの行は作品・コレクション・利用者を指す (外部キー)。ここでは版の列だけを見る。
    this.sqlite.exec("PRAGMA foreign_keys = OFF");
    this.db = this.asD1();
  }

  private asD1(): D1Database {
    const execute = ({ sql, args }: Statement) => {
      if (/^\s*SELECT/i.test(sql)) {
        const results = this.sqlite.prepare(sql).all(...args);
        return { results, meta: { changes: 0 } };
      }
      const info = this.sqlite.prepare(sql).run(...args);
      return { results: [], meta: { changes: Number(info.changes) } };
    };
    const statement = (sql: string, args: SQLInputValue[]): unknown => ({
      sql,
      args,
      bind: (...next: SQLInputValue[]) => statement(sql, next),
      all: () => Promise.resolve(execute({ sql, args })),
      run: () => Promise.resolve(execute({ sql, args })),
    });
    return {
      prepare: (sql: string) => statement(sql, []),
      batch: (statements: Statement[]) => {
        if (this.failNextBatch) {
          this.failNextBatch = false;
          return Promise.reject(new Error("D1 の不調"));
        }
        this.batched.push(...statements);
        this.sqlite.exec("BEGIN");
        try {
          const results = statements.map(execute);
          this.sqlite.exec("COMMIT");
          return Promise.resolve(results);
        } catch (error) {
          this.sqlite.exec("ROLLBACK");
          throw error;
        }
      },
    } as unknown as D1Database;
  }

  query(sql: string, ...args: SQLInputValue[]): string[] {
    return this.sqlite
      .prepare(sql)
      .all(...args)
      .map((row) => Object.values(row).map(String).join(" "));
  }

  addSketch(id: string, gist: string): void {
    this.sqlite
      .prepare(
        `INSERT INTO sketches (id, owner_id, gist_id, title, visibility,
                               created_at, updated_at)
         VALUES (?, ?, ?, 't', 'public', 0, 0)`
      )
      .run(id, OWNER, gist);
  }

  /** 実体を置く。所有は付けない (手放した後の形 — 参照だけが実体を守る)。 */
  putBlobs(digests: readonly string[]): void {
    for (const sha256 of digests) {
      this.sqlite
        .prepare(
          `INSERT OR IGNORE INTO blobs (sha256, size, mime, created_at)
           VALUES (?, 1, 'image/png', 0)`
        )
        .run(sha256);
    }
  }

  /** 版を 1 つ保存して、作品の今の版と顔にする。共用する台帳では直前の版と比べる。 */
  save(gist: string, n: number, digests: readonly string[]): void {
    this.putBlobs(digests);
    const previous = n > 0 ? this.refsOf(gist, rev(n - 1)) : [];
    const same =
      digests.length > 0 &&
      previous.join() === [...digests].sort().join() &&
      this.ledgerHas(gist, n - 1);
    const owner = this.shared && same ? this.ownerOf(gist, rev(n - 1)) : null;
    if (owner === null) this.addRefs(gist, rev(n), digests);
    for (const sha256 of digests) {
      this.sqlite
        .prepare("INSERT OR IGNORE INTO gist_blobs VALUES (?, ?)")
        .run(gist, sha256);
    }
    this.sqlite
      .prepare(
        `INSERT INTO gist_revisions (gist_id, revision, created_at, refs_revision)
         VALUES (?, ?, ?, ?)`
      )
      .run(gist, rev(n), NOW + n, owner);
    this.sqlite
      .prepare(
        `UPDATE sketches SET current_revision = ?1, published_revision = ?1
          WHERE gist_id = ?2`
      )
      .run(rev(n), gist);
  }

  addRefs(gist: string, revision: string, digests: readonly string[]): void {
    for (const sha256 of digests) {
      this.sqlite
        .prepare("INSERT INTO blob_refs VALUES (?, ?, ?, 0)")
        .run(gist, revision, sha256);
    }
  }

  private ledgerHas(gist: string, n: number): boolean {
    return this.revisions(gist).includes(rev(n));
  }

  ownerOf(gist: string, revision: string): string | null {
    return (
      this.query(
        `SELECT COALESCE(refs_revision, revision) FROM gist_revisions
          WHERE gist_id = ? AND revision = ?`,
        gist,
        revision
      )[0] ?? null
    );
  }

  /** その版の素材の集合。持ち主を 1 回だけ引く (ADR 0145 の読み方)。 */
  refsOf(gist: string, revision: string): string[] {
    return this.query(
      `SELECT r.sha256 FROM gist_revisions v
         JOIN blob_refs r
           ON r.gist_id = v.gist_id
          AND r.revision = COALESCE(v.refs_revision, v.revision)
        WHERE v.gist_id = ? AND v.revision = ?
        ORDER BY r.sha256`,
      gist,
      revision
    );
  }

  revisions(gist: string): string[] {
    return this.query(
      "SELECT revision FROM gist_revisions WHERE gist_id = ? ORDER BY revision",
      gist
    );
  }

  /** `blob_refs` に行のある版 (= 行を持っている持ち主)。 */
  refRows(gist: string): string[] {
    return this.query(
      "SELECT DISTINCT revision FROM blob_refs WHERE gist_id = ? ORDER BY revision",
      gist
    );
  }

  pin(sketchId: string, n: number): void {
    this.sqlite
      .prepare(
        `INSERT INTO studio_entries
           (collection_id, sketch_id, added_by, added_at, added_revision, kind)
         VALUES ('col', ?, ?, 0, ?, 'entry')`
      )
      .run(sketchId, OWNER, rev(n));
  }

  freeze(gist: string): void {
    this.sqlite
      .prepare("UPDATE sketches SET gist_deleted_at = ? WHERE gist_id = ?")
      .run(NOW, gist);
  }

  async retain() {
    const bucket = {
      delete: () => {
        this.onDelete?.();
        this.onDelete = null;
        return Promise.resolve();
      },
    } as unknown as R2Bucket;
    return retainRevisions(this.db, bucket, NOW);
  }

  /** 孤児と見なされる実体。マークを付け直して数える。 */
  async orphans(): Promise<string[]> {
    await unmarkRevivedBlobs(this.db);
    await markOrphanBlobs(this.db, NOW, 1_000);
    return this.query(
      "SELECT sha256 FROM blobs WHERE orphaned_at IS NOT NULL ORDER BY sha256"
    );
  }

  /** 操作の後に 2 つの台帳で揃うべきもの。 */
  async observe(digests: readonly string[]) {
    const gists = ["g-a", "g-b"];
    const using: Record<string, string[]> = {};
    for (const sha256 of digests) {
      const found = await sketchesUsingBlob(this.db, OWNER, sha256, 10);
      using[sha256] = found.map((sketch) => sketch.id).sort();
    }
    return {
      refs: gists.flatMap((gist) =>
        this.revisions(gist).map((revision) => ({
          gist,
          revision,
          refs: this.refsOf(gist, revision),
        }))
      ),
      gistBlobs: this.query(
        "SELECT gist_id, sha256 FROM gist_blobs ORDER BY gist_id, sha256"
      ),
      using,
      orphans: await this.orphans(),
    };
  }
}

/** 素材の組み合わせの変わり方。版の番号から、その版の素材を決める。 */
const PATTERNS = {
  固定: (count: number) => () => assets(count),
  // 7 版ごとに 1 点を新しい素材へ差し替える。
  差し替え: (count: number) => (n: number) =>
    count === 0
      ? []
      : [...assets(count - 1), asset(50 + (Math.floor(n / 7) % 20))],
  // 5 版ごとに、1 点を差し替えて元に戻すのを繰り返す (A → B → A)。
  元に戻す: (count: number) => (n: number) =>
    count === 0
      ? []
      : [...assets(count - 1), asset(Math.floor(n / 5) % 2 === 0 ? 50 : 51)],
} as const;

const CASES = [0, 2, 10].flatMap((count) =>
  (Object.keys(PATTERNS) as (keyof typeof PATTERNS)[]).map((pattern) => ({
    count,
    pattern,
  }))
);

const EXPIRED = 23;
const TOTAL = REVISION_RETENTION + EXPIRED;

/** 同じ保存の並びを、共用なしと共用ありの台帳に書く。 */
function pair(setup: (ledger: Ledger) => void): readonly [Ledger, Ledger] {
  const plain = new Ledger(false);
  const shared = new Ledger(true);
  setup(plain);
  setup(shared);
  return [plain, shared];
}

describe.each(CASES)("素材 $count 点・$pattern", ({ count, pattern }) => {
  const digestsAt = PATTERNS[pattern](count);
  // 差し替えの全種類と、別の作品だけが使う 1 点。
  const all = [
    ...assets(count),
    ...assets(20, 50),
    ...(count === 0 ? [] : [asset(90)]),
  ];

  /** 作品 A (N を超える) と、同じ素材を使う別の作品 B。 */
  const build = (ledger: Ledger) => {
    ledger.addSketch("A", "g-a");
    ledger.addSketch("B", "g-b");
    for (let n = 0; n < TOTAL; n += 1) ledger.save("g-a", n, digestsAt(n));
    for (let n = 0; n < 3; n += 1) {
      ledger.save("g-b", n, count === 0 ? [] : [asset(0), asset(90)]);
    }
  };

  async function expectSame(
    plain: Ledger,
    shared: Ledger
  ): Promise<Awaited<ReturnType<Ledger["observe"]>>> {
    const expected = await plain.observe(all);
    expect(await shared.observe(all)).toEqual(expected);
    return expected;
  }

  it("読み出し・片付け・削除の後に、共用なしと同じ集合が引ける", async () => {
    const [plain, shared] = pair(build);
    const saved = await expectSame(plain, shared);
    expect(saved.refs).toHaveLength(TOTAL + 3);
    for (let n = 0; n < TOTAL; n += 1) {
      expect(shared.refsOf("g-a", rev(n))).toEqual([...digestsAt(n)].sort());
    }
    // 共用した台帳は、組み合わせが変わった版にだけ行を持つ。
    if (count > 0) {
      const period = { 固定: TOTAL, 差し替え: 7, 元に戻す: 5 }[pattern];
      expect(shared.refRows("g-a")).toHaveLength(Math.ceil(TOTAL / period));
      expect(plain.refRows("g-a")).toHaveLength(TOTAL);
    }

    // 古い版の片付け。最初の持ち主 (rev0) も消える。
    for (const ledger of [plain, shared]) {
      expect((await ledger.retain()).removed).toBe(EXPIRED);
      expect(ledger.revisions("g-a")).not.toContain(rev(0));
    }
    await expectSame(plain, shared);

    // 作品 A を消しても、B の素材は残り、A だけの素材が孤児になる。
    for (const ledger of [plain, shared]) {
      expect(await deleteSketch(ledger.db, "A", OWNER, NOW)).toBe("g-a");
      expect(ledger.refRows("g-a")).toEqual([]);
    }
    const deleted = await expectSame(plain, shared);
    if (count > 0) expect(deleted.orphans).not.toContain(asset(0));

    // どの作品からも引けなくなった Gist (B) の回収。
    for (const ledger of [plain, shared]) {
      ledger.sqlite.exec("DELETE FROM sketches WHERE id = 'B'");
      expect(await forgetOrphanGist(ledger.db, "g-b")).toBe(
        false /* マークが無いので落とす行は台帳だけ */
      );
      expect(ledger.refRows("g-b")).toEqual([]);
    }
    await expectSame(plain, shared);
  });

  it("凍結した作品の止めた版 (提出版・顔・今の版) の素材が残る", async () => {
    const [plain, shared] = pair((ledger) => {
      build(ledger);
      // 提出した版は N の外。顔はその後の版。どちらも持ち主ではない版を選ぶ。
      ledger.pin("A", 3);
      ledger.sqlite
        .prepare("UPDATE sketches SET published_revision = ? WHERE id = 'A'")
        .run(rev(43));
    });
    // 凍結の前の片付けで、最初の持ち主が先に消えている。
    for (const ledger of [plain, shared]) await ledger.retain();
    await expectSame(plain, shared);
    expect(shared.revisions("g-a")).toContain(rev(3));

    for (const ledger of [plain, shared]) {
      ledger.freeze("g-a");
      await ledger.retain();
      expect(ledger.revisions("g-a")).toEqual([
        rev(3),
        rev(43),
        rev(TOTAL - 1),
      ]);
    }
    const frozen = await expectSame(plain, shared);
    // `gist_blobs` は落ちているので、素材を守るのは止めた版の参照の行だけ。
    expect(frozen.gistBlobs.filter((row) => row.startsWith("g-a"))).toEqual([]);
    for (const n of [3, 43, TOTAL - 1]) {
      expect(shared.refsOf("g-a", rev(n))).toEqual([...digestsAt(n)].sort());
      for (const sha256 of digestsAt(n)) {
        expect(frozen.orphans).not.toContain(sha256);
      }
    }
  });
});

describe("持ち主の版を片付けるとき", () => {
  const CAT = asset(1);
  const DOG = asset(2);

  const ledgerWith = (
    count: number,
    digestsAt: (n: number) => string[]
  ): Ledger => {
    const ledger = new Ledger(true);
    ledger.addSketch("A", "g-a");
    for (let n = 0; n < count; n += 1) ledger.save("g-a", n, digestsAt(n));
    return ledger;
  };

  it("最初の版 (持ち主) を消しても、後の版の参照の行を残し、素材を孤児にしない", async () => {
    const ledger = ledgerWith(REVISION_RETENTION + 1, () => [CAT, DOG]);
    await ledger.retain();
    expect(ledger.revisions("g-a")).not.toContain(rev(0));
    expect(ledger.refRows("g-a")).toEqual([rev(0)]);
    expect(ledger.refsOf("g-a", rev(1))).toEqual([CAT, DOG]);

    // `gist_blobs` の守りが無くても、参照の行だけで回収を止める。
    ledger.sqlite.exec("DELETE FROM gist_blobs");
    expect(await ledger.orphans()).toEqual([]);
    ledger.sqlite.exec("UPDATE blobs SET orphaned_at = 1");
    expect(await forgetBlob(ledger.db, CAT)).toBe(false);
  });

  it("使う版が最後の 1 つまで消えた回で、持ち主の行も消す", async () => {
    // rev0〜rev2 が CAT を共用し、rev3 から後は DOG。
    const digestsAt = (n: number) => (n < 3 ? [CAT] : [DOG]);
    const ledger = ledgerWith(REVISION_RETENTION + 1, digestsAt);
    for (let expired = 1; expired <= 3; expired += 1) {
      await ledger.retain();
      expect(ledger.revisions("g-a")[0]).toBe(rev(expired));
      expect(ledger.refRows("g-a")).toEqual(
        expired < 3 ? [rev(0), rev(3)] : [rev(3)]
      );
      ledger.save("g-a", REVISION_RETENTION + expired, [DOG]);
    }
    // 参照の行が消えても、Gist が使ったことは残る (ADR 0109 決定 4)。
    expect(await ledger.orphans()).toEqual([]);
  });

  it("持ち主が止めた版なら、使っていた版が先に消えても行を残す", async () => {
    const ledger = ledgerWith(REVISION_RETENTION + 5, (n) =>
      n < 5 ? [CAT] : [DOG]
    );
    ledger.pin("A", 0);
    await ledger.retain();
    expect(ledger.revisions("g-a").slice(0, 2)).toEqual([rev(0), rev(5)]);
    expect(ledger.refsOf("g-a", rev(0))).toEqual([CAT]);
  });

  it("gist_blobs に無い参照は、持ち主の行から写す", async () => {
    const ledger = ledgerWith(REVISION_RETENTION + 2, (n) =>
      n < 2 ? [CAT] : [DOG]
    );
    // 持ち主 (rev0) は前の回で消えた体。残った rev1 の参照の行は rev0 にある。
    ledger.sqlite
      .prepare("DELETE FROM gist_revisions WHERE revision = ?")
      .run(rev(0));
    ledger.save("g-a", REVISION_RETENTION + 2, [DOG]);
    ledger.sqlite.exec("DELETE FROM gist_blobs");
    await ledger.retain();
    expect(ledger.refRows("g-a")).toEqual([rev(2)]);
    expect(ledger.query("SELECT sha256 FROM gist_blobs")).toContain(CAT);
  });

  it("持ち主を指す版が自分の行も持っていたら、その版を消すときに一緒に消す", async () => {
    const ledger = ledgerWith(REVISION_RETENTION + 2, () => [CAT]);
    // 共用を始めた後に古いコードへ戻り、同じ版を書き直した体 (`storeRevision` の埋め直し)。
    await recordRefs(ledger.db, "g-a", rev(1), [CAT], NOW);
    expect(ledger.refRows("g-a")).toEqual([rev(0), rev(1)]);
    await ledger.retain();
    expect(ledger.refRows("g-a")).toEqual([rev(0)]);
    expect(ledger.refsOf("g-a", rev(2))).toEqual([CAT]);
  });

  it("台帳の batch が失敗したら何も変わらず、次の起動がやり直す", async () => {
    const ledger = ledgerWith(REVISION_RETENTION + 2, () => [CAT]);
    ledger.failNextBatch = true;
    expect((await ledger.retain()).failed).toBe(true);
    expect(ledger.revisions("g-a")).toContain(rev(0));
    expect(ledger.refsOf("g-a", rev(1))).toEqual([CAT]);

    expect((await ledger.retain()).removed).toBe(2);
    expect(ledger.refsOf("g-a", rev(2))).toEqual([CAT]);
  });

  it("消す版を選んだ後に、同じ持ち主を使う保存が来ても行を残す", async () => {
    // 凍結した作品の今の版 (rev2) が、選んだ後の保存で rev3 へ進む。
    const ledger = ledgerWith(3, () => [CAT]);
    ledger.freeze("g-a");
    ledger.onDelete = () => {
      ledger.save("g-a", 3, [CAT]);
    };
    await ledger.retain();
    expect(ledger.revisions("g-a")).toEqual([rev(2), rev(3)]);
    expect(ledger.refsOf("g-a", rev(3))).toEqual([CAT]);
    expect(await ledger.orphans()).toEqual([]);
  });

  it("別の作品の同じ名前の版を持ち主と取り違えない", async () => {
    const ledger = ledgerWith(REVISION_RETENTION + 1, () => [CAT]);
    ledger.addSketch("B", "g-b");
    // B の rev0 は自分が持ち主。A の rev1 以降が使う rev0 は A のもの。
    for (let n = 0; n <= REVISION_RETENTION; n += 1) {
      ledger.save("g-b", n, n === 0 ? [DOG] : []);
    }
    await ledger.retain();
    expect(ledger.refRows("g-a")).toEqual([rev(0)]);
    expect(ledger.refRows("g-b")).toEqual([]);
  });

  it("片付けの文は blob_refs を全部読まない (主キーか blob の索引で引く)", async () => {
    const ledger = ledgerWith(REVISION_RETENTION + 1, () => [CAT]);
    await ledger.retain();
    const plans = ledger.batched
      .filter(({ sql }) => sql.includes("blob_refs"))
      .map(({ sql, args }) =>
        ledger.sqlite
          .prepare(`EXPLAIN QUERY PLAN ${sql}`)
          .all(...args)
          .map((row) => String(row.detail))
      );
    expect(plans).toHaveLength(2);
    for (const plan of plans) {
      expect(plan.some((line) => line.startsWith("SEARCH blob_refs"))).toBe(
        true
      );
      expect(plan.some((line) => line.startsWith("SCAN blob_refs"))).toBe(
        false
      );
    }
  });
});

describe("手放しの判断 (sketchesUsingBlob)", () => {
  it("今の版が前の版の参照を使っていても、使用中の作品として出す", async () => {
    const ledger = new Ledger(true);
    ledger.addSketch("A", "g-a");
    ledger.save("g-a", 0, [asset(1)]);
    ledger.save("g-a", 1, [asset(1)]);
    expect(ledger.refRows("g-a")).toEqual([rev(0)]);
    expect(await sketchesUsingBlob(ledger.db, OWNER, asset(1), 5)).toEqual([
      { id: "A", title: "t" },
    ]);

    // 作品から外したら、持ち主の行が残っていても手放せる。
    ledger.save("g-a", 2, [asset(2)]);
    expect(await sketchesUsingBlob(ledger.db, OWNER, asset(1), 5)).toEqual([]);
  });

  it("版の台帳に行がまだ無い今の版は、自分の行で判断する", async () => {
    const ledger = new Ledger(true);
    ledger.addSketch("A", "g-a");
    ledger.addRefs("g-a", rev(0), [asset(1)]);
    ledger.sqlite
      .prepare("UPDATE sketches SET current_revision = ?")
      .run(rev(0));
    expect(await sketchesUsingBlob(ledger.db, OWNER, asset(1), 5)).toHaveLength(
      1
    );
  });
});
