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
  backfillListingHold,
  countListing,
  createSketchFromGist,
  getListingHold,
  listListingHoldBackfillTargets,
  setCurrentRevision,
} from "../src/lib/sketches/store";
import { sealEdit } from "../src/lib/sketches/seal";

const MIGRATIONS = new URL("../migrations/", import.meta.url);

/** `node:sqlite` を、ここで使う範囲の D1 の形に合わせる。 */
function asD1(sqlite: DatabaseSync): D1Database {
  const statement = (sql: string, args: SQLInputValue[]) => ({
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    all: () => Promise.resolve({ results: sqlite.prepare(sql).all(...args) }),
    first: () => Promise.resolve(sqlite.prepare(sql).get(...args) ?? null),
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

/**
 * 既存の作品の埋め戻し (#552)。この列より前の派生は `forked_from_digest` を持たないので、
 * 派生した時点の親の版のコピーから求めた指紋を渡して刻む。
 */
describe("埋め戻し", () => {
  /** この列より前に作った派生の体 (派生の指紋が無い)。 */
  function forgetForkDigest(): void {
    sqlite.exec(
      `UPDATE sketches SET forked_from_digest = NULL WHERE id = '${FORKED}'`
    );
  }

  function digest(id: string): unknown {
    return sqlite
      .prepare(`SELECT forked_from_digest FROM sketches WHERE id = ?`)
      .get(id)?.forked_from_digest;
  }

  it("配信している版のある作品を ID の順に引き、派生なら親の Gist と派生した時点の版も引く", async () => {
    await setCurrentRevision(db, PARENT, "rev-parent", null, 1, EDITED);
    await setCurrentRevision(db, FORKED, "rev1", null, 1, FORK_POINT);
    // PLAIN は版が無い (保存されていない体) ので引かない。

    const targets = await listListingHoldBackfillTargets(db, null, 10);
    expect(targets.map((target) => target.id)).toEqual([FORKED, PARENT]);
    expect(targets[0]).toEqual({
      id: FORKED,
      gistId: "gist-forked",
      currentRevision: "rev1",
      forkedFromDigest: FORK_POINT.fingerprint,
      parentGistId: "gist-parent",
      forkedFromRevision: "rev-parent",
    });
    expect(targets[1]?.parentGistId).toBeNull();

    // 続きから引く。
    expect(
      (await listListingHoldBackfillTargets(db, FORKED, 10)).map(
        (target) => target.id
      )
    ).toEqual([PARENT]);
    expect(await listListingHoldBackfillTargets(db, null, 1)).toHaveLength(1);
  });

  it("凍結・削除した作品は引かない", async () => {
    await setCurrentRevision(db, PARENT, "rev-parent", null, 1, EDITED);
    await setCurrentRevision(db, FORKED, "rev1", null, 1, FORK_POINT);
    sqlite.exec(
      `UPDATE sketches SET gist_deleted_at = 1 WHERE id = '${PARENT}'`
    );
    sqlite.exec(`UPDATE sketches SET deleted_at = 1 WHERE id = '${FORKED}'`);
    expect(await listListingHoldBackfillTargets(db, null, 10)).toEqual([]);
  });

  it("派生の指紋が無い派生に、親の版から求めた指紋を刻み、同じ中身なら載せない", async () => {
    await setCurrentRevision(db, FORKED, "rev1", null, 1, FORK_POINT);
    forgetForkDigest();
    sqlite.exec(`UPDATE sketches SET listing_hold = NULL`);

    expect(
      await backfillListingHold(db, FORKED, "rev1", FORK_POINT, "fork-point")
    ).toBe(true);
    expect(digest(FORKED)).toBe("fork-point");
    expect(hold(FORKED)).toBe("unchanged_fork");
    expect(await getListingHold(db, FORKED)).toBe("unchanged_fork");

    // 刻んだ指紋は、その後の版でも同じく比べられる。
    await setCurrentRevision(db, FORKED, "rev2", null, 2, EDITED);
    expect(hold(FORKED)).toBeNull();
    expect(await getListingHold(db, FORKED)).toBeNull();
  });

  it("派生のときに刻んだ指紋は上書きしない", async () => {
    await setCurrentRevision(db, FORKED, "rev1", null, 1, FORK_POINT);
    await backfillListingHold(db, FORKED, "rev1", FORK_POINT, "something-else");
    expect(digest(FORKED)).toBe(FORK_POINT.fingerprint);
    expect(hold(FORKED)).toBe("unchanged_fork");
  });

  it("親の版が読めない (指紋が無い) 派生は、雛形の判定だけ書く", async () => {
    await setCurrentRevision(db, FORKED, "rev1", null, 1, FORK_POINT);
    forgetForkDigest();
    sqlite.exec(`UPDATE sketches SET listing_hold = NULL`);

    await backfillListingHold(db, FORKED, "rev1", FORK_POINT, null);
    expect(hold(FORKED)).toBeNull();
    expect(digest(FORKED)).toBeNull();

    await backfillListingHold(db, FORKED, "rev1", TEMPLATE, null);
    expect(hold(FORKED)).toBe("template");
  });

  it("一覧に載る数と、公開なのに外れている数を数える (流す前後の記録)", async () => {
    await setCurrentRevision(db, PARENT, "rev-parent", null, 1, EDITED);
    await setCurrentRevision(db, FORKED, "rev1", null, 1, FORK_POINT);
    await setCurrentRevision(db, PLAIN, "rev1", null, 1, TEMPLATE);
    // 一覧に載るのは作品の顔がある作品だけ (#679)。区切りを付けて顔を作る。
    for (const id of [PARENT, FORKED, PLAIN]) {
      await sealEdit(db, id, 1, { touch: false });
    }
    expect(await countListing(db)).toEqual({ listed: 1, publicHeld: 2 });
  });

  it("雛形のままの既存の作品は載せない", async () => {
    await setCurrentRevision(db, PLAIN, "rev1", null, 1, EDITED);
    sqlite.exec(`UPDATE sketches SET listing_hold = NULL`);
    expect(await backfillListingHold(db, PLAIN, "rev1", TEMPLATE, null)).toBe(
      true
    );
    expect(hold(PLAIN)).toBe("template");
  });

  it("読んでいる間に版が進んでいたら書かない (新しい版の判定を古い版で上書きしない)", async () => {
    await setCurrentRevision(db, PLAIN, "rev2", null, 2, EDITED);
    expect(await backfillListingHold(db, PLAIN, "rev1", TEMPLATE, null)).toBe(
      false
    );
    expect(hold(PLAIN)).toBeNull();
  });
});
