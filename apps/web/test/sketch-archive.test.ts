/**
 * 作品を ZIP 一つで取り出す (#1170 / ADR 1170)。
 *
 * 約束は次のとおり。
 * - 入れるのは p5stage に保存済みの最新版。同期中の Gist は控えの末尾、凍結した作品と
 *   それ以外は `current_revision`。保存したことが無ければ無い
 * - 版のコピー 1 つと、その版の `assets.json` の素材・`LICENSE` だけを入れる。未同期の途中の版は入れない
 * - 版は作品の Gist のコピーからしか読まない (他の作品の版を名指ししても読めない)
 * - 素材が欠けていたら作らない
 */

import type { DatabaseSync } from "node:sqlite";

import {
  serializeAssetManifest,
  type AssetManifest,
  type SketchFiles,
} from "@p5stage/shared";
import { beforeEach, describe, expect, it } from "vitest";

import { archiveFolderName } from "../src/lib/archive/folder-name";
import { zipStream } from "../src/lib/archive/zip";
import { blobKey } from "../src/lib/assets/blob-store";
import {
  archiveContentDisposition,
  latestSavedRevision,
  prepareArchive,
  type ArchiveDeps,
} from "../src/lib/sketches/archive";
import { revisionKey } from "../src/lib/sketches/revision-store";

import { collect, readZip } from "./helpers/read-zip";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const ALICE = 7;
const GIST = "aaaaaaaaaaaaaaaaaaaa";
const OTHER_GIST = "bbbbbbbbbbbbbbbbbbbb";
const REV_SYNCED = "1".repeat(40);
const REV_PENDING_1 = "2".repeat(40);
const REV_PENDING_2 = "3".repeat(40);
const CAT_SHA = "c".repeat(64);
const SAVED_AT = Date.UTC(2026, 11, 20, 12, 0, 0);

const decoder = new TextDecoder();

let sqlite: DatabaseSync;
let db: D1Database;
let contents: Map<string, string>;
let blobs: Map<string, Uint8Array>;
let deps: ArchiveDeps;

function bucketOfText(map: Map<string, string>): R2Bucket {
  return {
    get: async (key: string) => {
      const value = map.get(key);
      return value === undefined ? null : { text: async () => value };
    },
  } as unknown as R2Bucket;
}

function bucketOfBytes(map: Map<string, Uint8Array>): R2Bucket {
  return {
    head: async (key: string) => {
      const value = map.get(key);
      return value === undefined ? null : { size: value.length };
    },
    get: async (key: string) => {
      const value = map.get(key);
      return value === undefined
        ? null
        : { size: value.length, body: new Blob([value as BlobPart]).stream() };
    },
  } as unknown as R2Bucket;
}

function putCopy(gistId: string, revision: string, files: SketchFiles): void {
  contents.set(revisionKey(gistId, revision), JSON.stringify(files));
}

function filesWithCat(code: string): SketchFiles {
  const manifest: AssetManifest = {
    version: 1,
    assets: { "cat.png": { sha256: CAT_SHA, size: 4, mime: "image/png" } },
  };
  return {
    "index.html": "<!doctype html>\n",
    "sketch.js": code,
    "assets.json": serializeAssetManifest(manifest),
  };
}

const sketch = {
  id: "sk-arch",
  title: "ねこ / 習作",
  gistId: GIST,
  currentRevision: REV_SYNCED,
  gistDeletedAt: null,
};

beforeEach(() => {
  sqlite = migratedSqlite();
  db = asD1(sqlite);
  sqlite
    .prepare(
      "INSERT INTO users (id, login, avatar_url, created_at, updated_at) VALUES (?, 'alice', NULL, 0, 0)"
    )
    .run(ALICE);
  contents = new Map();
  blobs = new Map([[blobKey(CAT_SHA), new Uint8Array([137, 80, 78, 71])]]);
  deps = { db, content: bucketOfText(contents), blobs: bucketOfBytes(blobs) };
});

/** 同期を始めた Gist にし、Gist に届いた版の後ろに未同期の版を 2 つ積む。 */
function startSync(): void {
  sqlite
    .prepare(
      `INSERT INTO gist_sync_state (gist_id, user_id, synced_revision, updated_at)
       VALUES (?, ?, ?, 0)`
    )
    .run(GIST, ALICE, REV_SYNCED);
  const add = sqlite.prepare(
    `INSERT INTO gist_outbox (gist_id, revision, parent, author_login, committed_at, extras)
     VALUES (?, ?, ?, 'alice', 0, '{}')`
  );
  add.run(GIST, REV_PENDING_1, REV_SYNCED);
  add.run(GIST, REV_PENDING_2, REV_PENDING_1);
}

describe("latestSavedRevision", () => {
  it("保存したことが無ければ無い", async () => {
    expect(
      await latestSavedRevision(db, {
        ...sketch,
        gistId: null,
        currentRevision: null,
      })
    ).toBeNull();
  });

  it("Gist へその場で書く作品は current_revision", async () => {
    expect(await latestSavedRevision(db, sketch)).toBe(REV_SYNCED);
  });

  it("同期を始めた Gist は控えの末尾 (Gist に届いた版より新しい)", async () => {
    startSync();
    expect(await latestSavedRevision(db, sketch)).toBe(REV_PENDING_2);
  });

  it("控えが空なら Gist に届いた先端", async () => {
    startSync();
    sqlite.prepare("DELETE FROM gist_outbox").run();
    expect(
      await latestSavedRevision(db, { ...sketch, currentRevision: null })
    ).toBe(REV_SYNCED);
  });

  it("凍結した作品は R2 に残る current_revision", async () => {
    startSync();
    expect(await latestSavedRevision(db, { ...sketch, gistDeletedAt: 1 })).toBe(
      REV_SYNCED
    );
  });
});

describe("prepareArchive", () => {
  const license = async (files: SketchFiles) =>
    `CC BY 4.0 — ${Object.keys(files).length} files\n`;

  it("その版のファイル・LICENSE・素材を作品名のフォルダに入れ、別の版は混ぜない", async () => {
    startSync();
    putCopy(GIST, REV_PENDING_1, filesWithCat("// 途中の版\n"));
    putCopy(GIST, REV_PENDING_2, filesWithCat("// 最新の版\n"));
    sqlite
      .prepare(
        "INSERT INTO gist_revisions (gist_id, revision, created_at) VALUES (?, ?, ?)"
      )
      .run(GIST, REV_PENDING_2, SAVED_AT);

    const revision = (await latestSavedRevision(db, sketch))!;
    const plan = await prepareArchive(deps, {
      sketch,
      revision,
      license,
      now: 0,
    });
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.folder).toBe("ねこ 習作");
    expect(plan.modifiedAt).toBe(SAVED_AT);

    const zip = readZip(
      await collect(zipStream(plan.entries, plan.modifiedAt))
    );
    expect(zip.map((e) => e.name)).toEqual([
      "ねこ 習作/assets.json",
      "ねこ 習作/index.html",
      "ねこ 習作/sketch.js",
      "ねこ 習作/LICENSE",
      "ねこ 習作/cat.png",
    ]);
    const byName = new Map(zip.map((e) => [e.name, e.data]));
    expect(decoder.decode(byName.get("ねこ 習作/sketch.js"))).toBe(
      "// 最新の版\n"
    );
    expect(decoder.decode(byName.get("ねこ 習作/LICENSE"))).toBe(
      "CC BY 4.0 — 3 files\n"
    );
    expect(byName.get("ねこ 習作/cat.png")).toEqual(
      new Uint8Array([137, 80, 78, 71])
    );
    expect(zip.every((e) => e.unixTime === SAVED_AT / 1000)).toBe(true);
  });

  it("素材が無い版は素材を入れず、台帳に版が無ければ渡した時刻を使う", async () => {
    putCopy(GIST, REV_SYNCED, { "index.html": "<p>hi</p>", "sketch.js": "x" });
    const plan = await prepareArchive(deps, {
      sketch,
      revision: REV_SYNCED,
      license,
      now: SAVED_AT,
    });
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.entries.map((e) => e.name)).toEqual([
      "ねこ 習作/index.html",
      "ねこ 習作/sketch.js",
      "ねこ 習作/LICENSE",
    ]);
    expect(plan.modifiedAt).toBe(SAVED_AT);
  });

  it("保存したことが無い作品は作らない", async () => {
    const plan = await prepareArchive(deps, {
      sketch: { ...sketch, gistId: null },
      revision: REV_SYNCED,
      license,
      now: 0,
    });
    expect(plan).toEqual({ ok: false, reason: "not_saved" });
  });

  it("他の作品の Gist の版を名指ししても読めない", async () => {
    putCopy(OTHER_GIST, REV_SYNCED, { "sketch.js": "他人の作品" });
    const plan = await prepareArchive(deps, {
      sketch,
      revision: REV_SYNCED,
      license,
      now: 0,
    });
    expect(plan).toEqual({ ok: false, reason: "unknown_revision" });
  });

  it("素材の正本が無い・大きさが違うなら作らない", async () => {
    putCopy(GIST, REV_SYNCED, filesWithCat("x"));
    blobs.set(blobKey(CAT_SHA), new Uint8Array([1, 2, 3]));
    expect(
      await prepareArchive(deps, {
        sketch,
        revision: REV_SYNCED,
        license,
        now: 0,
      })
    ).toEqual({ ok: false, reason: "missing_asset" });

    blobs.clear();
    expect(
      await prepareArchive(deps, {
        sketch,
        revision: REV_SYNCED,
        license,
        now: 0,
      })
    ).toEqual({ ok: false, reason: "missing_asset" });
  });

  it("assets.json が読めない版は作らない", async () => {
    putCopy(GIST, REV_SYNCED, { "sketch.js": "x", "assets.json": "{" });
    expect(
      await prepareArchive(deps, {
        sketch,
        revision: REV_SYNCED,
        license,
        now: 0,
      })
    ).toEqual({ ok: false, reason: "broken_manifest" });
  });
});

describe("archiveFolderName", () => {
  it("使えない文字・制御文字・端の点と空白を除く", () => {
    expect(archiveFolderName('  a/b\\c:d*e?f"g<h>i|j\tk.. ', "sk")).toBe(
      "a b c d e f g h i j k"
    );
    expect(archiveFolderName("...", "sk-1")).toBe("sk-1");
    expect(archiveFolderName("", "sk-1")).toBe("sk-1");
  });

  it("長い名前は 80 文字で切る", () => {
    expect(Array.from(archiveFolderName("あ".repeat(100), "sk"))).toHaveLength(
      80
    );
  });
});

describe("archiveContentDisposition", () => {
  it("ASCII の名前と RFC 5987 の UTF-8 の名前を両方付ける", () => {
    expect(archiveContentDisposition("ねこ (1)", "sk-1")).toBe(
      `attachment; filename="p5stage-sk-1.zip"; filename*=UTF-8''${encodeURIComponent("ねこ ")}%281%29.zip`
    );
  });
});
