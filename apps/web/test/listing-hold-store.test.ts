/**
 * 一覧に載せない理由 (`sketches.listing_hold`) の書き込み (#450 / ADR 0084)。
 *
 * 判定は `setCurrentRevision` が版と同じ文で書く。派生は作るときに子の最初の版の指紋
 * (`forked_from_digest`) を刻み、版が進むたびにそれと比べる。SQL の中にある性質なので、
 * Node 同梱の SQLite (`node:sqlite`) に実際のマイグレーションをすべて当てて確かめる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  createSketchFromGist,
  setCurrentRevision,
} from "../src/lib/sketches/store";

const MIGRATIONS = new URL("../migrations/", import.meta.url);

/** `node:sqlite` を、ここで使う範囲の D1 の形に合わせる。 */
function asD1(sqlite: DatabaseSync): D1Database {
  const statement = (sql: string, args: SQLInputValue[]) => ({
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    run: () => {
      const info = sqlite.prepare(sql).run(...args);
      return Promise.resolve({
        results: [],
        success: true,
        meta: { changes: Number(info.changes) },
      });
    },
  });
  return {
    prepare: (sql: string) => statement(sql, []),
  } as unknown as D1Database;
}

const OWNER = 7;
const PARENT = "PPPPPPPPPPPPPPPP";
const FORKED = "FFFFFFFFFFFFFFFF";
const PLAIN = "AAAAAAAAAAAAAAAA";

const FORK_POINT = { fingerprint: "fork-point", template: false } as const;
const EDITED = { fingerprint: "edited", template: false } as const;
const TEMPLATE = { fingerprint: "template", template: true } as const;

let sqlite: DatabaseSync;
let db: D1Database;

function hold(id: string): unknown {
  return sqlite
    .prepare(`SELECT listing_hold FROM sketches WHERE id = ?`)
    .get(id)?.listing_hold;
}

const INPUT = {
  title: "t",
  description: "",
  visibility: "public",
  license: "CC-BY-SA-4.0",
} as const;

beforeEach(async () => {
  sqlite = new DatabaseSync(":memory:");
  db = asD1(sqlite);
  for (const name of readdirSync(MIGRATIONS)
    .filter((entry) => entry.endsWith(".sql"))
    .sort()) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  sqlite.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
     VALUES (${String(OWNER)}, 'owner', NULL, 0, 0)`
  );
  await createSketchFromGist(
    db,
    OWNER,
    INPUT,
    "gist-parent",
    true,
    0,
    null,
    PARENT
  );
  await createSketchFromGist(
    db,
    OWNER,
    INPUT,
    "gist-plain",
    true,
    0,
    null,
    PLAIN
  );
  await createSketchFromGist(
    db,
    OWNER,
    INPUT,
    "gist-forked",
    true,
    0,
    {
      sketchId: PARENT,
      revision: "rev-parent",
      license: "CC-BY-SA-4.0",
      digest: FORK_POINT.fingerprint,
    },
    FORKED
  );
});

describe("一覧に載せない理由", () => {
  it("作ったばかりの作品は理由を持たない (版が無いので一覧の別の条件で外れる)", () => {
    expect(hold(PLAIN)).toBeNull();
    expect(hold(FORKED)).toBeNull();
  });

  it("派生の最初の版は「何も変えていない派生」", async () => {
    await setCurrentRevision(db, FORKED, "rev1", null, 1, FORK_POINT);
    expect(hold(FORKED)).toBe("unchanged_fork");
  });

  it("派生した時点から変えた版は理由が外れる", async () => {
    await setCurrentRevision(db, FORKED, "rev1", null, 1, FORK_POINT);
    await setCurrentRevision(db, FORKED, "rev2", null, 2, EDITED);
    expect(hold(FORKED)).toBeNull();
  });

  it("変えたあと派生した時点の中身へ戻すと、また「何も変えていない派生」", async () => {
    await setCurrentRevision(db, FORKED, "rev2", null, 2, EDITED);
    await setCurrentRevision(db, FORKED, "rev3", null, 3, FORK_POINT);
    expect(hold(FORKED)).toBe("unchanged_fork");
  });

  it("派生でない作品は、指紋が何であれ派生の理由を持たない", async () => {
    await setCurrentRevision(db, PLAIN, "rev1", null, 1, FORK_POINT);
    expect(hold(PLAIN)).toBeNull();
  });

  it("雛形のままの版は「雛形のまま」、書いたら外れる", async () => {
    await setCurrentRevision(db, PLAIN, "rev1", null, 1, TEMPLATE);
    expect(hold(PLAIN)).toBe("template");

    await setCurrentRevision(db, PLAIN, "rev2", null, 2, EDITED);
    expect(hold(PLAIN)).toBeNull();
  });

  it("雛形のままの作品からの派生は「雛形のまま」を優先する", async () => {
    await setCurrentRevision(db, FORKED, "rev1", null, 1, {
      fingerprint: FORK_POINT.fingerprint,
      template: true,
    });
    expect(hold(FORKED)).toBe("template");
  });
});
