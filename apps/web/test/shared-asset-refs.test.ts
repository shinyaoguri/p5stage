/**
 * 素材の参照 (`blob_refs`) を続く版で共用して書き、読み出し・片付け・削除・回収が正しく
 * 扱うか (#910 / ADR 0145)。
 *
 * 素材の組み合わせが直前の版と同じ版は行を書かず、行を持つ版 (持ち主) を
 * `gist_revisions.refs_revision` で指す。**同じ保存の並びを、版ごとに行を書く台帳 (共用する
 * 前の書き方) と、本物の保存 (`storeRevision`) で共用する台帳の 2 つに書き、同じ操作の後に
 * 同じ素材の集合が引けること**を突き合わせる。約束は次のとおり。
 *
 * - 共用するのは、直前の版の持ち主の行と、素材の sha256 の集合が過不足なく等しいときだけ
 * - 途中で失敗しても、版だけが台帳にあって参照が無い状態は残らない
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

import { ASSET_MANIFEST_VERSION, withAssetManifest } from "@p5stage/shared";

import {
  forgetBlob,
  markOrphanBlobs,
  recordRefs,
  sketchesUsingBlob,
  unclaimedDigests,
  unmarkRevivedBlobs,
} from "../src/lib/assets/store";
import { forgetOrphanGist } from "../src/lib/sketches/orphan-gists";
import { publishRevision, storeRevision } from "../src/lib/sketches/publish";
import { recordRevisions } from "../src/lib/sketches/revision-log";
import { retainRevisions } from "../src/lib/sketches/revision-retention";
import {
  RECENT_RETENTION_MS,
  REVISION_RETENTION,
} from "../src/lib/sketches/revision-view";
import { deleteSketch } from "../src/lib/sketches/store";

const env = vi.hoisted((): { DB?: D1Database; CONTENT?: R2Bucket } => ({}));
vi.mock("cloudflare:workers", () => ({ env }));
vi.mock("../src/lib/live/notify", () => ({ notifyRevision: () => {} }));

const MIGRATIONS = new URL("../migrations/", import.meta.url);
const OWNER = 7;
const NOW = 1_800_000_000_000;

interface Statement {
  readonly sql: string;
  readonly args: SQLInputValue[];
}

/** 版の SHA。n が大きいほど新しい。 */
const rev = (n: number) => `rev${String(n).padStart(4, "0")}`;
/** 素材の sha256 (マニフェストが読める形 — 64 桁の 16 進)。 */
const asset = (n: number) => String(n).padStart(64, "0");
const assets = (count: number, from = 0) =>
  Array.from({ length: count }, (_, index) => asset(from + index));

/**
 * その素材を使う作品の中身。ファイル名と並びは版ごとに変える (共用の判断は sha256 の集合
 * だけを見る)。
 */
function filesWith(n: number, digests: readonly string[]) {
  const files = { "sketch.js": `// ${n}` };
  if (digests.length === 0) return files;
  const ordered = n % 2 === 0 ? digests : [...digests].reverse();
  return withAssetManifest(files, {
    version: ASSET_MANIFEST_VERSION,
    assets: Object.fromEntries(
      ordered.map((sha256, index) => [
        `${n}-${index}.png`,
        { sha256, size: 1, mime: "image/png" as const },
      ])
    ),
  });
}

/**
 * 台帳 1 つ。`shared` なら本物の保存 (`storeRevision`) で書く。そうでなければ、版ごとに
 * 自分の行を書く (共用する前の書き方)。
 */
class Ledger {
  readonly sqlite = new DatabaseSync(":memory:");
  readonly db: D1Database;
  /** batch で送った文 (実行計画を見るのに使う)。 */
  readonly batched: Statement[] = [];
  /** batch の外で送った文の数。 */
  unbatched = 0;
  failNextBatch = false;
  /** 次の batch を、この番目の文の手前で失敗させる (途中の失敗)。 */
  failAtStatement: number | null = null;
  /** R2 にあるコピーのキー。 */
  readonly copies = new Set<string>();
  /** R2 の削除の最中に走らせる処理 (片付けの最中の保存を模す)。 */
  onDelete: (() => Promise<void>) | null = null;
  /** R2 への書き込みの最中に走らせる処理 (保存の最中の片付けを模す)。 */
  onPut: ((key: string) => Promise<void>) | null = null;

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
      if (/^\s*(SELECT|WITH)/i.test(sql)) {
        const results = this.sqlite.prepare(sql).all(...args);
        return { results, meta: { changes: 0 } };
      }
      const info = this.sqlite.prepare(sql).run(...args);
      return { results: [], meta: { changes: Number(info.changes) } };
    };
    const alone = (each: Statement) => {
      this.unbatched += 1;
      return Promise.resolve(execute(each));
    };
    const statement = (sql: string, args: SQLInputValue[]): unknown => ({
      sql,
      args,
      bind: (...next: SQLInputValue[]) => statement(sql, next),
      all: () => alone({ sql, args }),
      run: () => alone({ sql, args }),
    });
    return {
      prepare: (sql: string) => statement(sql, []),
      batch: (statements: Statement[]) => {
        if (this.failNextBatch) {
          this.failNextBatch = false;
          return Promise.reject(new Error("D1 の不調"));
        }
        this.batched.push(...statements);
        const failAt = this.failAtStatement;
        this.failAtStatement = null;
        this.sqlite.exec("BEGIN");
        try {
          const results = statements.map((each, index) => {
            if (index === failAt) throw new Error("D1 の不調");
            return execute(each);
          });
          this.sqlite.exec("COMMIT");
          return Promise.resolve(results);
        } catch (error) {
          this.sqlite.exec("ROLLBACK");
          return Promise.reject(error as Error);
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

  readonly bucket = {
    put: async (key: string) => {
      await this.onPut?.(key);
      this.copies.add(key);
    },
    delete: async (keys: string[]) => {
      const hook = this.onDelete;
      this.onDelete = null;
      await hook?.();
      for (const key of keys) this.copies.delete(key);
    },
  } as unknown as R2Bucket;

  /** コピーと台帳だけを書く (今の版は進めない)。 */
  async store(
    gist: string,
    n: number,
    digests: readonly string[],
    at = NOW + n
  ): Promise<void> {
    if (this.shared) {
      env.DB = this.db;
      env.CONTENT = this.bucket;
      return storeRevision(gist, rev(n), filesWith(n, digests), at);
    }
    await recordRefs(this.db, gist, rev(n), digests, at);
    await recordRevisions(this.db, [
      { gistId: gist, revision: rev(n), createdAt: at },
    ]);
  }

  /** 版を 1 つ保存して、作品の今の版と顔にする。 */
  async save(
    gist: string,
    n: number,
    digests: readonly string[]
  ): Promise<void> {
    this.putBlobs(digests);
    await this.store(gist, n, digests);
    this.sqlite
      .prepare(
        `UPDATE sketches SET current_revision = ?1, published_revision = ?1
          WHERE gist_id = ?2`
      )
      .run(rev(n), gist);
  }

  /** 版の台帳の `refs_revision`。行が無ければ undefined。 */
  refsRevision(gist: string, n: number): unknown {
    return this.sqlite
      .prepare(
        `SELECT refs_revision FROM gist_revisions
          WHERE gist_id = ? AND revision = ?`
      )
      .get(gist, rev(n))?.refs_revision;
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

  /** 片付け。直近の編集 (24 時間 — #914) に入らなくなってから走らせる。 */
  async retain() {
    return retainRevisions(this.db, this.bucket, NOW + 2 * RECENT_RETENTION_MS);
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
async function pair(
  setup: (ledger: Ledger) => Promise<void>
): Promise<readonly [Ledger, Ledger]> {
  const plain = new Ledger(false);
  const shared = new Ledger(true);
  await setup(plain);
  await setup(shared);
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
  const build = async (ledger: Ledger) => {
    ledger.addSketch("A", "g-a");
    ledger.addSketch("B", "g-b");
    for (let n = 0; n < TOTAL; n += 1) {
      await ledger.save("g-a", n, digestsAt(n));
    }
    for (let n = 0; n < 3; n += 1) {
      await ledger.save("g-b", n, count === 0 ? [] : [asset(0), asset(90)]);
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
    const [plain, shared] = await pair(build);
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
    const [plain, shared] = await pair(async (ledger) => {
      await build(ledger);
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

  const ledgerWith = async (
    count: number,
    digestsAt: (n: number) => string[]
  ): Promise<Ledger> => {
    const ledger = new Ledger(true);
    ledger.addSketch("A", "g-a");
    for (let n = 0; n < count; n += 1) {
      await ledger.save("g-a", n, digestsAt(n));
    }
    return ledger;
  };

  it("最初の版 (持ち主) を消しても、後の版の参照の行を残し、素材を孤児にしない", async () => {
    const ledger = await ledgerWith(REVISION_RETENTION + 1, () => [CAT, DOG]);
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
    const ledger = await ledgerWith(REVISION_RETENTION + 1, digestsAt);
    for (let expired = 1; expired <= 3; expired += 1) {
      await ledger.retain();
      expect(ledger.revisions("g-a")[0]).toBe(rev(expired));
      expect(ledger.refRows("g-a")).toEqual(
        expired < 3 ? [rev(0), rev(3)] : [rev(3)]
      );
      await ledger.save("g-a", REVISION_RETENTION + expired, [DOG]);
    }
    // 参照の行が消えても、Gist が使ったことは残る (ADR 0109 決定 4)。
    expect(await ledger.orphans()).toEqual([]);
  });

  it("持ち主が止めた版なら、使っていた版が先に消えても行を残す", async () => {
    const ledger = await ledgerWith(REVISION_RETENTION + 5, (n) =>
      n < 5 ? [CAT] : [DOG]
    );
    ledger.pin("A", 0);
    await ledger.retain();
    expect(ledger.revisions("g-a").slice(0, 2)).toEqual([rev(0), rev(5)]);
    expect(ledger.refsOf("g-a", rev(0))).toEqual([CAT]);
  });

  it("gist_blobs に無い参照は、持ち主の行から写す", async () => {
    const ledger = await ledgerWith(REVISION_RETENTION + 2, (n) =>
      n < 2 ? [CAT] : [DOG]
    );
    // 持ち主 (rev0) は前の回で消えた体。残った rev1 の参照の行は rev0 にある。
    ledger.sqlite
      .prepare("DELETE FROM gist_revisions WHERE revision = ?")
      .run(rev(0));
    await ledger.save("g-a", REVISION_RETENTION + 2, [DOG]);
    ledger.sqlite.exec("DELETE FROM gist_blobs");
    await ledger.retain();
    expect(ledger.refRows("g-a")).toEqual([rev(2)]);
    expect(ledger.query("SELECT sha256 FROM gist_blobs")).toContain(CAT);
  });

  it("持ち主を指す版が自分の行も持っていたら、その版を消すときに一緒に消す", async () => {
    const ledger = await ledgerWith(REVISION_RETENTION + 2, () => [CAT]);
    // 共用を始めた後に 1 段目のコードへ戻り、同じ版を書き直した体 (閲覧時の埋め直し)。
    await recordRefs(ledger.db, "g-a", rev(1), [CAT], NOW);
    expect(ledger.refRows("g-a")).toEqual([rev(0), rev(1)]);
    await ledger.retain();
    expect(ledger.refRows("g-a")).toEqual([rev(0)]);
    expect(ledger.refsOf("g-a", rev(2))).toEqual([CAT]);
  });

  it("台帳の batch が失敗したら何も変わらず、次の起動がやり直す", async () => {
    const ledger = await ledgerWith(REVISION_RETENTION + 2, () => [CAT]);
    ledger.failNextBatch = true;
    expect((await ledger.retain()).failed).toBe(true);
    expect(ledger.revisions("g-a")).toContain(rev(0));
    expect(ledger.refsOf("g-a", rev(1))).toEqual([CAT]);

    expect((await ledger.retain()).removed).toBe(2);
    expect(ledger.refsOf("g-a", rev(2))).toEqual([CAT]);
  });

  it("消す版を選んだ後に、同じ持ち主を使う保存が来ても行を残す", async () => {
    // 凍結した作品の今の版 (rev2) が、選んだ後の保存で rev3 へ進む。
    const ledger = await ledgerWith(3, () => [CAT]);
    ledger.freeze("g-a");
    ledger.onDelete = async () => {
      await ledger.save("g-a", 3, [CAT]);
    };
    await ledger.retain();
    expect(ledger.revisions("g-a")).toEqual([rev(2), rev(3)]);
    expect(ledger.refsOf("g-a", rev(3))).toEqual([CAT]);
    expect(await ledger.orphans()).toEqual([]);
  });

  it("別の作品の同じ名前の版を持ち主と取り違えない", async () => {
    const ledger = await ledgerWith(REVISION_RETENTION + 1, () => [CAT]);
    ledger.addSketch("B", "g-b");
    // B の rev0 は自分が持ち主。A の rev1 以降が使う rev0 は A のもの。
    for (let n = 0; n <= REVISION_RETENTION; n += 1) {
      await ledger.save("g-b", n, n === 0 ? [DOG] : []);
    }
    await ledger.retain();
    expect(ledger.refRows("g-a")).toEqual([rev(0)]);
    expect(ledger.refRows("g-b")).toEqual([]);
  });

  it("片付けの文は blob_refs を全部読まない (主キーか blob の索引で引く)", async () => {
    const ledger = await ledgerWith(REVISION_RETENTION + 1, () => [CAT]);
    ledger.batched.length = 0;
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

describe("共用する書き込み (storeRevision)", () => {
  const CAT = asset(1);
  const DOG = asset(2);
  const FOX = asset(3);

  /** 版を続けて保存した台帳。素材は版の番号の順に並べて渡す。 */
  const ledgerOf = async (...versions: string[][]): Promise<Ledger> => {
    const ledger = new Ledger(true);
    ledger.addSketch("A", "g-a");
    for (const [n, digests] of versions.entries()) {
      await ledger.save("g-a", n, digests);
    }
    return ledger;
  };

  it("続く同じ組み合わせは最初の版を指し、鎖にしない", async () => {
    const ledger = await ledgerOf([CAT, DOG], [DOG, CAT], [CAT, DOG]);
    expect([0, 1, 2].map((n) => ledger.refsRevision("g-a", n))).toEqual([
      null,
      rev(0),
      rev(0),
    ]);
    expect(ledger.refRows("g-a")).toEqual([rev(0)]);
  });

  it.each([
    ["減った", [CAT, DOG], [CAT]],
    ["増えた", [CAT], [CAT, DOG]],
    ["入れ替わった", [CAT, DOG], [CAT, FOX]],
  ])("組み合わせが%sら自分の行を書く", async (_, before, after) => {
    const ledger = await ledgerOf(before, after);
    expect(ledger.refsRevision("g-a", 1)).toBeNull();
    expect(ledger.refsOf("g-a", rev(1))).toEqual(after);
  });

  it("見るのは直前の版だけ。元に戻した版は自分の行を書く", async () => {
    const ledger = await ledgerOf([CAT], [DOG], [CAT], [CAT]);
    expect([0, 1, 2, 3].map((n) => ledger.refsRevision("g-a", n))).toEqual([
      null,
      null,
      null,
      rev(2),
    ]);
  });

  it("素材の無い版は共用せず、引き継ぐ元にもならない", async () => {
    const ledger = await ledgerOf([], [], [CAT], [], [CAT]);
    for (let n = 0; n < 5; n += 1) {
      expect(ledger.refsRevision("g-a", n)).toBeNull();
    }
    expect(ledger.refRows("g-a")).toEqual([rev(2), rev(4)]);
  });

  it("別の作品の版は、組み合わせが同じでも引き継がない", async () => {
    const ledger = await ledgerOf([CAT]);
    ledger.addSketch("B", "g-b");
    await ledger.save("g-b", 1, [CAT]);
    expect(ledger.refsRevision("g-b", 1)).toBeNull();
    expect(ledger.refRows("g-b")).toEqual([rev(1)]);
    // 間に別の作品の保存が挟まっても、自分の作品の直前の版は変わらない。
    await ledger.save("g-a", 2, [CAT]);
    expect(ledger.refsRevision("g-a", 2)).toBe(rev(0));
  });

  it("直前の版の行が足りなければ引き継がない (書きかけ・バックフィル前)", async () => {
    const ledger = await ledgerOf([CAT, DOG]);
    ledger.sqlite.prepare("DELETE FROM blob_refs WHERE sha256 = ?").run(DOG);
    await ledger.save("g-a", 1, [CAT, DOG]);
    expect(ledger.refsRevision("g-a", 1)).toBeNull();

    // 版の行だけがあって、参照がまだ無い版も同じ。
    ledger.sqlite.exec("DELETE FROM blob_refs");
    await ledger.save("g-a", 2, [CAT, DOG]);
    expect(ledger.refsRevision("g-a", 2)).toBeNull();
    expect(ledger.refsOf("g-a", rev(2))).toEqual([CAT, DOG]);
  });

  it("共用する版でも gist_blobs を書く", async () => {
    const ledger = await ledgerOf([CAT]);
    ledger.sqlite.exec("DELETE FROM gist_blobs");
    await ledger.save("g-a", 1, [CAT]);
    expect(ledger.refsRevision("g-a", 1)).toBe(rev(0));
    expect(ledger.query("SELECT sha256 FROM gist_blobs")).toEqual([CAT]);
  });

  it("同じ版の再試行は、決めた持ち主も時刻も変えず、行も増やさない", async () => {
    const ledger = await ledgerOf([CAT], [CAT], [DOG], [CAT], [CAT]);
    const rows = () => [
      ledger.query("SELECT * FROM gist_revisions ORDER BY revision"),
      ledger.query("SELECT * FROM blob_refs ORDER BY revision, sha256"),
    ];
    const before = rows();
    // 共用した版 (1)・自分が持ち主の版 (0 と 3)・最新の版 (4)。
    for (const n of [0, 1, 3, 4]) {
      await ledger.store("g-a", n, [CAT], NOW + 100);
    }
    expect(rows()).toEqual(before);
  });

  it("版の行が NULL で既にあれば、直前の版と同じでも自分の行を書く", async () => {
    const ledger = await ledgerOf([CAT]);
    // リビジョン台帳のバックフィルが、版の行だけを載せた体。
    await recordRevisions(ledger.db, [
      { gistId: "g-a", revision: rev(1), createdAt: NOW + 1 },
    ]);
    ledger.putBlobs([CAT]);
    await ledger.store("g-a", 1, [CAT]);
    expect(ledger.refsRevision("g-a", 1)).toBeNull();
    expect(ledger.refRows("g-a")).toEqual([rev(0), rev(1)]);
  });

  it("台帳から片付いた持ち主がもう一度来ても、自分を指さない", async () => {
    const ledger = await ledgerOf([CAT], [CAT]);
    ledger.sqlite
      .prepare("DELETE FROM gist_revisions WHERE revision = ?")
      .run(rev(0));
    await ledger.store("g-a", 0, [CAT], NOW + 100);
    expect(ledger.refsRevision("g-a", 0)).toBeNull();
    expect(ledger.refsOf("g-a", rev(0))).toEqual([CAT]);
    expect(ledger.refRows("g-a")).toEqual([rev(0)]);
  });

  describe("途中の失敗", () => {
    const publish = (ledger: Ledger, n: number, digests: string[]) => {
      env.DB = ledger.db;
      env.CONTENT = ledger.bucket;
      return publishRevision(
        "A",
        "g-a",
        rev(n),
        filesWith(n, digests),
        null,
        false,
        { committedAt: NOW + n }
      );
    };
    const current = (ledger: Ledger) =>
      ledger.query("SELECT current_revision FROM sketches WHERE id = 'A'")[0];

    it("R2 に書けなければ、台帳にも載らない", async () => {
      const ledger = await ledgerOf([CAT]);
      ledger.onPut = () => Promise.reject(new Error("R2 の不調"));
      expect(await publish(ledger, 1, [CAT])).toBe(false);
      expect(ledger.revisions("g-a")).toEqual([rev(0)]);
      expect(current(ledger)).toBe(rev(0));
    });

    it.each(
      [0, 1, 2].flatMap((failAt) => [
        { failAt, kind: "共用する版", digests: [CAT] },
        { failAt, kind: "自分の行を書く版", digests: [CAT, DOG] },
      ])
    )(
      "$kind: 台帳の $failAt 番目の文で落ちたら何も載らず、再試行で揃う",
      async ({ failAt, digests }) => {
        const ledger = await ledgerOf([CAT]);
        ledger.putBlobs(digests);
        ledger.failAtStatement = failAt;
        expect(await publish(ledger, 1, digests)).toBe(false);
        // コピーだけが残る。配信の版は進まず、前の版の参照も変わらない。
        expect(ledger.copies).toContain(`gists/g-a/${rev(1)}.json`);
        expect(ledger.revisions("g-a")).toEqual([rev(0)]);
        expect(ledger.refRows("g-a")).toEqual([rev(0)]);
        expect(ledger.query("SELECT sha256 FROM gist_blobs")).toEqual([CAT]);
        expect(current(ledger)).toBe(rev(0));

        expect(await publish(ledger, 1, digests)).toBe(true);
        expect(ledger.refsOf("g-a", rev(1))).toEqual(digests);
        expect(current(ledger)).toBe(rev(1));
        expect(await ledger.orphans()).toEqual([]);
      }
    );
  });

  describe("並行する処理", () => {
    /** R2 への書き込みを、版ごとに止めておく。 */
    const holdPuts = (ledger: Ledger) => {
      const releases = new Map<string, () => void>();
      ledger.onPut = (key) =>
        new Promise((resolve) => {
          releases.set(key.slice("gists/g-a/".length, -".json".length), () => {
            resolve();
          });
        });
      return (n: number) => releases.get(rev(n))?.();
    };

    it.each([
      [1, 2],
      [2, 1],
    ])(
      "2 つの保存が %i → %i の順に載っても、どちらの参照も引ける",
      async (first, second) => {
        for (const [one, two] of [
          [[CAT], [CAT]],
          [[CAT], [DOG]],
          [[DOG], [DOG]],
        ] as const) {
          const ledger = await ledgerOf([CAT]);
          ledger.putBlobs([...one, ...two]);
          const release = holdPuts(ledger);
          const saves = new Map([
            [1, ledger.store("g-a", 1, one)],
            [2, ledger.store("g-a", 2, two)],
          ]);
          for (const n of [first, second]) {
            release(n);
            await saves.get(n);
          }
          expect(ledger.refsOf("g-a", rev(1))).toEqual(one);
          expect(ledger.refsOf("g-a", rev(2))).toEqual(two);
          ledger.sqlite.exec("DELETE FROM gist_blobs");
          expect(await ledger.orphans()).toEqual([]);
        }
      }
    );

    it("同じ版を 2 つの処理が書いても、行は 1 組だけ", async () => {
      const ledger = await ledgerOf([CAT]);
      await Promise.all([
        ledger.store("g-a", 1, [CAT, DOG]),
        ledger.store("g-a", 1, [CAT, DOG]),
      ]);
      expect(ledger.refsRevision("g-a", 1)).toBeNull();
      expect(ledger.query("SELECT COUNT(*) FROM blob_refs")).toEqual(["3"]);
    });

    it("保存の最中に片付けが直前の版を消したら、自分の行を書く", async () => {
      // 凍結した作品。rev1 は今の版になる前に止まり、片付けの対象になる。
      const ledger = await ledgerOf([DOG]);
      ledger.putBlobs([CAT]);
      await ledger.store("g-a", 1, [CAT]);
      ledger.freeze("g-a");
      ledger.onPut = async () => {
        ledger.onPut = null;
        await ledger.retain();
        expect(ledger.refRows("g-a")).toEqual([rev(0)]);
      };
      await ledger.store("g-a", 2, [CAT]);
      expect(ledger.refsRevision("g-a", 2)).toBeNull();
      expect(ledger.refsOf("g-a", rev(2))).toEqual([CAT]);
      expect(await ledger.orphans()).toEqual([]);
    });

    it("片付けが消す版を選んだ後に直前の版を引き継いでも、行が残る", async () => {
      const ledger = await ledgerOf([DOG]);
      ledger.putBlobs([CAT]);
      await ledger.store("g-a", 1, [CAT]);
      ledger.freeze("g-a");
      ledger.onDelete = () => ledger.store("g-a", 2, [CAT]);
      await ledger.retain();
      // 持ち主 (rev1) は台帳から消え、行は使う版 (rev2) のために残る。
      expect(ledger.revisions("g-a")).toEqual([rev(0), rev(2)]);
      expect(ledger.refsRevision("g-a", 2)).toBe(rev(1));
      expect(ledger.refsOf("g-a", rev(2))).toEqual([CAT]);
      expect(await ledger.orphans()).toEqual([]);
    });

    it("保存の最中に作品が消えたら、消えた版を指さない", async () => {
      const ledger = await ledgerOf([CAT]);
      ledger.onPut = async () => {
        await deleteSketch(ledger.db, "A", OWNER, NOW);
      };
      await ledger.store("g-a", 1, [CAT]);
      expect(ledger.refsRevision("g-a", 1)).toBeNull();
      expect(ledger.refsOf("g-a", rev(1))).toEqual([CAT]);
    });
  });

  it("参照を共用していても、手放した素材は所有していないと答える", async () => {
    const ledger = await ledgerOf([CAT], [CAT]);
    const own = ledger.sqlite.prepare(
      "INSERT INTO user_blobs VALUES (?, ?, 0)"
    );
    own.run(OWNER, CAT);
    expect(await unclaimedDigests(ledger.db, OWNER, [CAT])).toEqual([]);
    ledger.sqlite.exec("DELETE FROM user_blobs");
    // 保存の経路 (files.ts・delivery.ts) はこれを見て断る。直前の版と同じでも通さない。
    expect(await unclaimedDigests(ledger.db, OWNER, [CAT])).toEqual([CAT]);
    // 手放した後も、使っている版の実体は孤児にならない。
    expect(await ledger.orphans()).toEqual([]);
  });

  it("比べるのも書くのも 1 つの batch。素材が多くても 3 文・束縛値 7 個まで", async () => {
    const ledger = await ledgerOf([]);
    const many = assets(300, 1_000);
    ledger.putBlobs(many);
    for (const n of [1, 2]) {
      ledger.batched.length = 0;
      ledger.unbatched = 0;
      await ledger.store("g-a", n, many);
      // batch の外で直前の版を読むと、比べた後に片付けが割り込む隙間ができる。
      expect(ledger.unbatched).toBe(0);
      expect(ledger.batched).toHaveLength(3);
      for (const { args } of ledger.batched) {
        expect(args.length).toBeLessThanOrEqual(7);
      }
      expect(ledger.refsOf("g-a", rev(n))).toEqual(many);
    }
    expect(ledger.refsRevision("g-a", 2)).toBe(rev(1));
  });

  it("書き込みの文は、どの表も全部読まず、並べ替えもしない", async () => {
    const ledger = await ledgerOf([CAT], [CAT]);
    const lines = ledger.batched.flatMap(({ sql, args }) =>
      ledger.sqlite
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...args)
        .map((row) => String(row.detail))
    );
    expect(lines.join("\n")).toMatch(/SEARCH r .*gist_id=\? AND revision=\?/);
    expect(lines.join("\n")).toContain(
      "SEARCH v USING INDEX gist_revisions_order (gist_id=?)"
    );
    for (const line of lines) {
      // 読み流すのは、渡した素材の配列 (json_each) と、1 行の副問い合わせだけ。
      if (line.startsWith("SCAN")) {
        expect(line).toMatch(/VIRTUAL TABLE|^SCAN p$|CONSTANT ROW/);
      }
      expect(line).not.toContain("TEMP B-TREE");
    }
  });
});

describe("手放しの判断 (sketchesUsingBlob)", () => {
  it("今の版が前の版の参照を使っていても、使用中の作品として出す", async () => {
    const ledger = new Ledger(true);
    ledger.addSketch("A", "g-a");
    await ledger.save("g-a", 0, [asset(1)]);
    await ledger.save("g-a", 1, [asset(1)]);
    expect(ledger.refRows("g-a")).toEqual([rev(0)]);
    expect(await sketchesUsingBlob(ledger.db, OWNER, asset(1), 5)).toEqual([
      { id: "A", title: "t" },
    ]);

    // 作品から外したら、持ち主の行が残っていても手放せる。
    await ledger.save("g-a", 2, [asset(2)]);
    expect(await sketchesUsingBlob(ledger.db, OWNER, asset(1), 5)).toEqual([]);
  });

  it("版の台帳に行がまだ無い今の版は、自分の行で判断する", async () => {
    const ledger = new Ledger(true);
    ledger.addSketch("A", "g-a");
    await recordRefs(ledger.db, "g-a", rev(0), [asset(1)], NOW);
    ledger.sqlite
      .prepare("UPDATE sketches SET current_revision = ?")
      .run(rev(0));
    expect(await sketchesUsingBlob(ledger.db, OWNER, asset(1), 5)).toHaveLength(
      1
    );
  });
});
