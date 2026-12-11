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
  deleteSketch,
  getListingHold,
  listListingHoldBackfillTargets,
  listPublicSketches,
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
    batch: async (statements: readonly { run: () => Promise<unknown> }[]) => {
      const results: unknown[] = [];
      for (const each of statements) results.push(await each.run());
      return results;
    },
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

/** 作品の顔の判定 (一覧が見る列 — #704)。 */
function faceHold(id: string): unknown {
  return sqlite
    .prepare(`SELECT published_listing_hold FROM sketches WHERE id = ?`)
    .get(id)?.published_listing_hold;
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
 * 作品の顔の判定 (`published_listing_hold` — #704)。一覧が見るのは、作者以外に見せている版の
 * 判定。作者の最新の判定 (`listing_hold`) は、保存のたびに作者へ知らせるために残る。
 */
describe("作品の顔の、一覧に載せない理由", () => {
  async function listed(): Promise<readonly string[]> {
    return (await listPublicSketches(db, 50)).items.map((item) => item.id);
  }

  it("雛形の顔は、雛形でない版を保存しても区切りまで一覧に載らない", async () => {
    await setCurrentRevision(db, PLAIN, "rev1", null, 1, TEMPLATE);
    await sealEdit(db, PLAIN, 1);
    await setCurrentRevision(db, PLAIN, "rev2", null, 2, EDITED);

    // 作者への知らせは最新で決まる。
    expect(await getListingHold(db, PLAIN)).toBeNull();
    expect(faceHold(PLAIN)).toBe("template");
    expect(await listed()).not.toContain(PLAIN);

    await sealEdit(db, PLAIN, 3);
    expect(faceHold(PLAIN)).toBeNull();
    expect(await listed()).toContain(PLAIN);
  });

  it("雛形でない顔は、編集中に雛形へ戻しても区切りまで一覧に残る", async () => {
    await setCurrentRevision(db, PLAIN, "rev1", null, 1, EDITED);
    await sealEdit(db, PLAIN, 1);
    await setCurrentRevision(db, PLAIN, "rev2", null, 2, TEMPLATE);

    expect(await getListingHold(db, PLAIN)).toBe("template");
    expect(await listed()).toContain(PLAIN);
    expect(await countListing(db)).toEqual({ listed: 1, publicHeld: 0 });

    await sealEdit(db, PLAIN, 3);
    expect(await listed()).not.toContain(PLAIN);
    expect(await countListing(db)).toEqual({ listed: 0, publicHeld: 1 });
  });

  it("ライブ中は、カードに出す作者の最新で決める", async () => {
    await setCurrentRevision(db, PLAIN, "rev1", null, 1, TEMPLATE);
    await sealEdit(db, PLAIN, 1);
    sqlite.exec(`UPDATE sketches SET live_since = 1 WHERE id = '${PLAIN}'`);
    expect(await listed()).not.toContain(PLAIN);

    await setCurrentRevision(db, PLAIN, "rev2", null, 2, EDITED);
    expect(await listed()).toContain(PLAIN);
  });

  it("顔と同じ版を書き直したら (閲覧時の埋め合わせ)、顔の判定も書き直す", async () => {
    await setCurrentRevision(db, PLAIN, "rev1", null, 1, EDITED);
    await sealEdit(db, PLAIN, 1);
    // 区切りは版が同じなら空振りするので、版を書く文が顔の判定も書く。
    await setCurrentRevision(db, PLAIN, "rev1", null, 2, TEMPLATE);
    expect(faceHold(PLAIN)).toBe("template");
  });

  it("削除したら判定も外す", async () => {
    await setCurrentRevision(db, PLAIN, "rev1", null, 1, TEMPLATE);
    await sealEdit(db, PLAIN, 1);
    expect(faceHold(PLAIN)).toBe("template");
    await deleteSketch(db, PLAIN, OWNER, 5);
    expect(faceHold(PLAIN)).toBeNull();
  });
});

describe("migration 0047 (既存の作品の顔の判定)", () => {
  it("今の判定を顔の判定に写す", () => {
    sqlite = new DatabaseSync(":memory:");
    const names = readdirSync(MIGRATIONS)
      .filter((entry) => entry.endsWith(".sql"))
      .sort();
    const at = names.findIndex((name) => name.startsWith("0047_"));
    expect(at).toBeGreaterThan(0);
    const migrate = (targets: readonly string[]) => {
      for (const name of targets) {
        sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
      }
    };
    migrate(names.slice(0, at));
    sqlite.exec(
      `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
       VALUES (1, 'u', NULL, 0, 0);
       INSERT INTO sketches (id, owner_id, gist_id, title, visibility,
                             created_at, updated_at, current_revision,
                             published_revision, listing_hold)
       VALUES ('held', 1, 'g1', 't', 'public', 0, 0, 'r1', 'r1', 'unchanged_fork'),
              ('free', 1, 'g2', 't', 'public', 0, 0, 'r1', 'r1', NULL);`
    );
    migrate(names.slice(at));
    expect(faceHold("held")).toBe("unchanged_fork");
    expect(faceHold("free")).toBeNull();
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

  it("読んだ版が作品の顔なら、顔の判定も書き直す。顔でなければ触らない (#704)", async () => {
    await setCurrentRevision(db, PLAIN, "rev1", null, 1, EDITED);
    await sealEdit(db, PLAIN, 1);
    await backfillListingHold(db, PLAIN, "rev1", TEMPLATE, null);
    expect(faceHold(PLAIN)).toBe("template");

    await setCurrentRevision(db, PLAIN, "rev2", null, 2, TEMPLATE);
    await backfillListingHold(db, PLAIN, "rev2", EDITED, null);
    expect(hold(PLAIN)).toBeNull();
    expect(faceHold(PLAIN)).toBe("template");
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
