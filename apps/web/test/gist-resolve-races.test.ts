/**
 * 止まった Gist の同期を解消している間に動いたときと、解消した後に版の ID を引く側 (#1219 / ADR 0153)。
 *
 * - 画面を開いた後に Gist か控えが動いていたら、何も書き換えない
 * - 共有・提出した旧い ID も、作品の顔と区切りの境もそのまま
 * - 長く止まって溜まった版も、欠けずに順に届く
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  lastRevision,
  listOutboxRevisions,
  readOutbox,
  readSyncState,
  stopSync,
} from "../src/lib/sketches/gist-outbox";
import { MAX_REBASE_REVISIONS } from "../src/lib/sketches/gist-rebase";
import {
  inspectStoppedSync,
  MAX_RESOLVE_REVISIONS,
} from "../src/lib/sketches/gist-resolve";
import { findReplacement } from "../src/lib/sketches/revision-aliases";
import { listRevisions } from "../src/lib/sketches/revision-log";
import { getRevision } from "../src/lib/sketches/revision-store";
import { sealEdit } from "../src/lib/sketches/seal";
import { deleteSketch } from "../src/lib/sketches/store";

import { git } from "./helpers/fake-gist";
import {
  ALICE,
  files,
  GIST,
  js,
  SKETCH,
  syncBench,
  type SyncBench,
} from "./helpers/sync-bench";

vi.mock("cloudflare:workers", () => ({
  env: { PUBLIC_WEB_ORIGIN: "http://localhost:4321" },
  waitUntil: () => undefined,
}));

let bench: SyncBench;
beforeEach(async () => {
  bench = await syncBench();
});
afterEach(() => bench.dispose());

interface SketchRow {
  readonly published_revision: string | null;
  readonly sealed_through: number | null;
}

describe("選んでいる間に動いたとき", () => {
  async function opened() {
    const mine = await bench.save(js("// 1\n"));
    const edited = bench.gist.edit({ "sketch.js": "// 外\n" });
    await bench.step();
    return { mine, edited, view: await bench.open() };
  }

  it("Gist がさらに編集されていたら何も変えず、選び直せば届く", async () => {
    const { mine, edited, view } = await opened();
    const second = bench.gist.edit({ "sketch.js": "// もっと外\n" });
    const before = bench.snapshot();
    expect(await bench.submit(view, { "sketch.js": "github" })).toEqual({
      kind: "moved",
    });
    expect(bench.snapshot()).toEqual(before);
    const added = (await bench.resolve(await bench.open(), {
      "sketch.js": "github",
    }))!;
    await bench.step();
    bench.expectHistory([
      added,
      await bench.replaced(mine),
      second,
      edited,
      bench.base,
    ]);
    expect(bench.gist.show(added, "sketch.js")).toBe("// もっと外\n");
  });

  it("別のタブが保存していたら何も変えない", async () => {
    const { view } = await opened();
    await bench.save(js("// 2\n"));
    const before = bench.snapshot();
    expect((await bench.submit(view, { "sketch.js": "github" })).kind).toBe(
      "moved"
    );
    expect(bench.snapshot()).toEqual(before);
  });

  it("組み直している途中で保存が足されたら、全体を取り消す", async () => {
    const { view } = await opened();
    let before: unknown;
    bench.hooks.afterPut = async () => {
      await bench.save(js("// 2\n"));
      before = bench.snapshot();
    };
    expect((await bench.submit(view, { "sketch.js": "github" })).kind).toBe(
      "moved"
    );
    expect(bench.snapshot()).toEqual(before);
    await bench.resolve(await bench.open(), { "sketch.js": "p5stage" });
    expect((await bench.step()).kind).toBe("synced");
    expect(bench.gist.show(bench.gist.tip(), "sketch.js")).toBe("// 2\n");
  });

  it("組み直している途中で作品が削除されたら、何も書かない", async () => {
    const { view } = await opened();
    bench.hooks.afterPut = async () => {
      await deleteSketch(bench.db, SKETCH, ALICE, Date.now());
    };
    expect((await bench.submit(view, { "sketch.js": "github" })).kind).toBe(
      "moved"
    );
    for (const table of ["gist_outbox", "gist_sync_state"])
      expect(bench.rows(`SELECT * FROM ${table}`)).toEqual([]);
  });

  it("同じ要求が 2 回来ても、版は重ならない", async () => {
    const { view } = await opened();
    await bench.resolve(view, { "sketch.js": "github" });
    const before = bench.snapshot();
    expect((await bench.submit(view, { "sketch.js": "github" })).kind).toBe(
      "moved"
    );
    expect(bench.snapshot()).toEqual(before);
  });

  it("再開した後、送る直前にさらに編集されても上書きしない", async () => {
    const { view } = await opened();
    await bench.resolve(view, { "sketch.js": "p5stage" });
    let second = "";
    bench.gist.beforePost = () => {
      bench.gist.beforePost = null;
      second = bench.gist.edit({ "sketch.js": "// もっと外\n" });
    };
    expect(await bench.step()).toMatchObject({
      kind: "stopped",
      detail: "conflict",
    });
    expect(bench.gist.tip()).toBe(second);
    // もう一度解消でき、旧い ID も最後までたどれる。
    await bench.resolve(await bench.open(), { "sketch.js": "p5stage" });
    expect((await bench.step()).kind).toBe("synced");
    expect(bench.gist.show(bench.gist.tip(), "sketch.js")).toBe("// 1\n");
  });

  it("GitHub で元の先端へ戻されても、版の対応が輪にならない", async () => {
    const { mine, view } = await opened();
    await bench.resolve(view, { "sketch.js": "p5stage" });
    const moved = await bench.replaced(mine);
    git(bench.gist.work, [
      "push",
      "--quiet",
      "--force",
      "origin",
      `${bench.base}:main`,
    ]);
    expect(await bench.step()).toMatchObject({ detail: "no_base" });
    await bench.resolve(await bench.open(), { "sketch.js": "p5stage" });
    expect((await bench.step()).kind).toBe("synced");
    // 編集元の上に組み直すと、もとの版と同じ SHA になる。
    bench.expectHistory([mine, bench.base]);
    expect(await findReplacement(bench.db, GIST, mine)).toBeNull();
    expect(await findReplacement(bench.db, GIST, moved)).toBe(mine);
  });
});

describe("版の ID を引く側", () => {
  it("作品の顔と区切りの境を保ち、足した版は次の区切りまで伏せる", async () => {
    const face = await bench.save(js("// 1\n"));
    await sealEdit(bench.db, SKETCH, Date.now());
    const hidden = await bench.save(js("// 2\n"));
    const before = bench.rows<SketchRow>("SELECT * FROM sketches")[0]!;
    const sessions = bench.rows<object>("SELECT * FROM sketch_edit_sessions");
    const edited = bench.gist.edit({ "sketch.js": "// 外\n" });
    await bench.step();
    const added = (await bench.resolve(await bench.open(), {
      "sketch.js": "github",
    }))!;

    const after = bench.rows<SketchRow>("SELECT * FROM sketches")[0]!;
    expect(after).toEqual({
      ...before,
      current_revision: await bench.replaced(hidden),
      published_revision: await bench.replaced(face),
    });
    expect(bench.rows("SELECT * FROM sketch_edit_sessions")).toEqual(
      sessions.map((session) => ({
        ...session,
        revision: after.published_revision,
      }))
    );
    const visible = await listRevisions(
      bench.db,
      GIST,
      50,
      after.sealed_through
    );
    expect(visible.map((entry) => entry.revision)).toEqual([
      after.published_revision,
      edited,
      bench.base,
    ]);
    expect(await lastRevision(bench.db, GIST)).toBe(added);
    // 出した・共有した旧い ID のコピーも、中身のまま残る。
    expect(
      await getRevision({ db: bench.db, bucket: bench.bucket }, GIST, face)
    ).toEqual(js("// 1\n"));
  });

  it("素材の参照は、旧い版と同じ行を共用する", async () => {
    const sha256 = "b".repeat(64);
    bench.sqlite
      .prepare("INSERT INTO gist_blobs (gist_id, sha256) VALUES (?, ?)")
      .run(GIST, sha256);
    const manifest = JSON.stringify({
      version: 1,
      assets: { "a.png": { sha256, size: 1, mime: "image/png" } },
    });
    const mine = await bench.save(
      files({ "sketch.js": "// 1\n", "assets.json": manifest })
    );
    bench.gist.edit({ "sketch.js": "// 外\n" });
    await bench.step();
    await bench.resolve(await bench.open(), { "sketch.js": "p5stage" });
    const owner = (revision: string) =>
      bench.sqlite
        .prepare(
          "SELECT COALESCE(refs_revision, revision) AS owner FROM gist_revisions WHERE revision = ?"
        )
        .get(revision);
    expect(owner(await bench.replaced(mine))).toEqual(owner(mine));
  });
});

describe("溜まった版", () => {
  /** 中身を R2 に置き、控えに `count` 版を直に積む (保存を 1 回ずつ通すより速い)。 */
  const pile = async (count: number) => {
    for (let i = 0; i < count; i += 1) await bench.save(js(`// ${i}\n`));
  };

  it("自動で統合できる数を超えても、全部を順に届ける", async () => {
    const count = MAX_REBASE_REVISIONS + 5;
    await pile(count);
    bench.gist.edit({ "a.js": "a\n" });
    expect(await bench.step()).toMatchObject({ detail: "too_many" });
    await bench.resolve(await bench.open(), {});
    const chain = await listOutboxRevisions(
      bench.db,
      GIST,
      (await readSyncState(bench.db, GIST))!.syncedRevision
    );
    expect(chain).toHaveLength(count + 1);
    expect(await bench.step()).toMatchObject({ revisions: 100 });
    expect(await bench.step()).toMatchObject({ revisions: 6 });
    expect(bench.gist.history().slice(0, count + 1)).toEqual(
      [...chain].reverse()
    );
    expect(bench.gist.show(chain[count - 1]!, "sketch.js")).toBe(
      `// ${count - 1}\n`
    );
    expect(bench.gist.show(bench.gist.tip(), "a.js")).toBe("a\n");
  });

  it("上限を超えていたら出せない", async () => {
    await bench.save(js("// 1\n"));
    const [entry] = await readOutbox(bench.db, GIST, bench.base, 1);
    const insert = bench.sqlite.prepare(
      `INSERT INTO gist_outbox (gist_id, revision, parent, author_login, committed_at, urgent, extras)
       VALUES (?, ?, ?, 'alice', 0, 0, '{}')`
    );
    let parent = entry!.revision;
    for (let i = 0; i < MAX_RESOLVE_REVISIONS; i += 1) {
      const revision = i.toString(16).padStart(40, "0");
      insert.run(GIST, revision, parent);
      parent = revision;
    }
    const edited = bench.gist.edit({ "sketch.js": "// 外\n" });
    await stopSync(bench.db, GIST, "diverged", edited, Date.now());
    expect(await inspectStoppedSync(bench.input)).toEqual({
      kind: "blocked",
      reason: "too_many",
    });
  });
});
