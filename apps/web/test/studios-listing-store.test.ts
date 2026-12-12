/**
 * 公開のスタジオの一覧と検索 (#455 / ADR 0115)。
 *
 * - **載るのは `public` で、削除しておらず、運営の処分の無いスタジオだけ**
 * - **並び**: 受付中の回のあるスタジオを最も近い締切の順に前へ、その後ろに受付中の回の無い
 *   スタジオを作った順の新しい順に
 * - **受付中の回**: 準備中でなく、受付が始まっていて、締切があり、締切を過ぎていない
 *   (締切ちょうどは受付中)。受付を閉じたスタジオには無い
 * - **作品数**: 所属していない人に見える作品の数
 * - **検索**: 語をすべて題か説明に含む。`%` `_` は字として扱う
 *
 * `node:sqlite` に実際のマイグレーションを全部当てて確かめる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  listPublicStudios,
  searchPublicStudios,
} from "../src/lib/studios/store";

interface FakeStatement {
  bind(...next: SQLInputValue[]): FakeStatement;
  all(): Promise<{ results: Record<string, unknown>[] }>;
}

/** `node:sqlite` を、ここで使う範囲 (読むだけ) の D1 の形に合わせる。 */
function asD1(sqlite: DatabaseSync): D1Database {
  const statement = (sql: string, args: SQLInputValue[]): FakeStatement => ({
    bind: (...next) => statement(sql, next),
    all: () =>
      Promise.resolve({
        results: sqlite
          .prepare(sql)
          .all(...args)
          .map((row) => ({ ...row })),
      }),
  });
  return {
    prepare: (sql: string) => statement(sql, []),
  } as unknown as D1Database;
}

const MIGRATIONS = new URL("../migrations/", import.meta.url);

const HOST = 1;
const MEMBER = 2;
const NOW = 1_000_000;
const LIMIT = 60;

let sqlite: DatabaseSync;
let db: D1Database;

interface StudioSeed {
  readonly title?: string;
  readonly description?: string;
  readonly visibility?: "members" | "unlisted" | "public";
  readonly createdAt?: number;
  readonly archivedAt?: number | null;
  readonly deletedAt?: number | null;
  readonly hold?: "pending" | "hidden" | null;
}

function addStudio(id: string, seed: StudioSeed = {}): void {
  sqlite
    .prepare(
      `INSERT INTO studios (id, owner_id, title, description, invite_token, visibility, join_policy,
                            archived_at, deleted_at, moderation_hold, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'invite', ?, ?, ?, ?, 0)`
    )
    .run(
      id,
      HOST,
      seed.title ?? id,
      seed.description ?? "",
      `token-${id}`,
      seed.visibility ?? "public",
      seed.archivedAt ?? null,
      seed.deletedAt ?? null,
      seed.hold ?? null,
      seed.createdAt ?? 0
    );
  sqlite
    .prepare(
      "INSERT INTO studio_members (studio_id, user_id, role, joined_at) VALUES (?, ?, 'host', 0)"
    )
    .run(id, HOST);
}

interface CollectionSeed {
  readonly title?: string;
  readonly deadlineAt?: number | null;
  readonly opensAt?: number | null;
  readonly draft?: boolean;
  readonly hostsOnly?: boolean;
  readonly position?: number;
}

function addCollection(
  id: string,
  studioId: string,
  seed: CollectionSeed = {}
): void {
  sqlite
    .prepare(
      `INSERT INTO studio_collections (id, studio_id, title, description, position, deadline_at,
                                       opens_at, draft, hosts_only, created_at, updated_at)
       VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, 0, 0)`
    )
    .run(
      id,
      studioId,
      seed.title ?? id,
      seed.position ?? 0,
      seed.deadlineAt ?? null,
      seed.opensAt ?? null,
      seed.draft === true ? 1 : 0,
      seed.hostsOnly === true ? 1 : 0
    );
}

function addSketch(
  id: string,
  visibility: "public" | "unlisted",
  deletedAt: number | null = null
): void {
  sqlite
    .prepare(
      `INSERT INTO sketches (id, owner_id, gist_id, title, visibility, current_revision, deleted_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'rev', ?, 0, 0)`
    )
    .run(id, MEMBER, `gist-${id}`, id, visibility, deletedAt);
}

function addEntry(
  collectionId: string,
  sketchId: string,
  options: { kind?: "entry" | "pick"; exposed?: boolean } = {}
): void {
  sqlite
    .prepare(
      `INSERT INTO studio_entries (collection_id, sketch_id, added_by, added_at, added_revision, kind, exposed)
       VALUES (?, ?, ?, 0, 'rev', ?, ?)`
    )
    .run(
      collectionId,
      sketchId,
      options.kind === "pick" ? HOST : MEMBER,
      options.kind ?? "entry",
      options.exposed === false ? 0 : 1
    );
}

async function listedIds(): Promise<string[]> {
  return (await listPublicStudios(db, NOW, LIMIT)).map((studio) => studio.id);
}

beforeEach(() => {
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
       (${MEMBER}, 'member', NULL, 0, 0)`
  );
});

describe("載るスタジオ", () => {
  it("public のスタジオだけが載り、members と unlisted は載らない", async () => {
    addStudio("s-public");
    addStudio("s-unlisted", { visibility: "unlisted" });
    addStudio("s-members", { visibility: "members" });

    expect(await listedIds()).toEqual(["s-public"]);
  });

  it("削除したスタジオと、運営の処分 (pending も hidden も) のスタジオは載らない", async () => {
    addStudio("s-ok");
    addStudio("s-deleted", { deletedAt: 1 });
    addStudio("s-pending", { hold: "pending" });
    addStudio("s-hidden", { hold: "hidden" });

    expect(await listedIds()).toEqual(["s-ok"]);
  });

  it("主催の login と作った時刻をカードに返す", async () => {
    addStudio("s-card", { title: "作品展", createdAt: 42 });

    expect(await listPublicStudios(db, NOW, LIMIT)).toEqual([
      {
        id: "s-card",
        title: "作品展",
        ownerLogin: "host",
        createdAt: 42,
        openRound: null,
        works: 0,
      },
    ]);
  });

  it("件数の上限で切る", async () => {
    for (let index = 0; index < 5; index += 1) {
      addStudio(`s-${index}`, { createdAt: index });
    }

    expect(
      (await listPublicStudios(db, NOW, 3)).map((studio) => studio.id)
    ).toEqual(["s-4", "s-3", "s-2"]);
  });
});

describe("並び", () => {
  it("受付中の回のあるスタジオを締切が近い順に前へ、残りを作った順の新しい順に", async () => {
    addStudio("s-old-no-round", { createdAt: 1 });
    addStudio("s-new-no-round", { createdAt: 9 });
    addStudio("s-far", { createdAt: 2 });
    addCollection("c-far", "s-far", { deadlineAt: NOW + 5000 });
    addStudio("s-near", { createdAt: 3 });
    addCollection("c-near", "s-near", { deadlineAt: NOW + 100 });

    expect(await listedIds()).toEqual([
      "s-near",
      "s-far",
      "s-new-no-round",
      "s-old-no-round",
    ]);
  });

  it("受付中の回が複数あれば、締切の最も近い回をカードに出し、その締切で並べる", async () => {
    addStudio("s-two");
    addCollection("c-later", "s-two", {
      title: "後の回",
      deadlineAt: NOW + 900,
    });
    addCollection("c-sooner", "s-two", {
      title: "先の回",
      deadlineAt: NOW + 300,
      position: 1,
    });
    addStudio("s-middle");
    addCollection("c-middle", "s-middle", { deadlineAt: NOW + 600 });

    const listed = await listPublicStudios(db, NOW, LIMIT);
    expect(listed.map((studio) => studio.id)).toEqual(["s-two", "s-middle"]);
    expect(listed[0]?.openRound).toEqual({
      title: "先の回",
      deadlineAt: NOW + 300,
    });
  });
});

describe("受付中の回", () => {
  async function roundOf(studioId: string) {
    const listed = await listPublicStudios(db, NOW, LIMIT);
    return listed.find((studio) => studio.id === studioId)?.openRound;
  }

  it("締切ちょうどは受付中、1 ミリ秒でも過ぎたら受付中ではない", async () => {
    addStudio("s-just");
    addCollection("c-just", "s-just", { deadlineAt: NOW });
    addStudio("s-past");
    addCollection("c-past", "s-past", { deadlineAt: NOW - 1 });

    expect(await roundOf("s-just")).toEqual({
      title: "c-just",
      deadlineAt: NOW,
    });
    expect(await roundOf("s-past")).toBeNull();
  });

  it("受付の開始前の回は数えず、開始ちょうどからは数える", async () => {
    addStudio("s-before");
    addCollection("c-before", "s-before", {
      opensAt: NOW + 1,
      deadlineAt: NOW + 100,
    });
    addStudio("s-opening");
    addCollection("c-opening", "s-opening", {
      opensAt: NOW,
      deadlineAt: NOW + 100,
    });

    expect(await roundOf("s-before")).toBeNull();
    expect(await roundOf("s-opening")).not.toBeNull();
  });

  it("準備中の回と締切の無い回は数えない", async () => {
    addStudio("s-draft");
    addCollection("c-draft", "s-draft", { draft: true, deadlineAt: NOW + 1 });
    addStudio("s-no-deadline");
    addCollection("c-no-deadline", "s-no-deadline");

    expect(await roundOf("s-draft")).toBeNull();
    expect(await roundOf("s-no-deadline")).toBeNull();
  });

  it("受付を閉じたスタジオには受付中の回が無い (一覧には載る)", async () => {
    addStudio("s-archived", { archivedAt: 1 });
    addCollection("c-archived", "s-archived", { deadlineAt: NOW + 100 });

    expect(await listedIds()).toEqual(["s-archived"]);
    expect(await roundOf("s-archived")).toBeNull();
  });
});

describe("作品数", () => {
  beforeEach(() => {
    addStudio("s-works");
    addCollection("c-open", "s-works");
  });

  async function works(): Promise<number | undefined> {
    return (await listPublicStudios(db, NOW, LIMIT))[0]?.works;
  }

  it("公開作品と、外に開いた後に出された限定公開の作品を数える", async () => {
    addSketch("w-public", "public");
    addSketch("w-exposed", "unlisted");
    addEntry("c-open", "w-public", { exposed: false });
    addEntry("c-open", "w-exposed", { exposed: true });

    expect(await works()).toBe(2);
  });

  it("members の間に出された限定公開の作品と、削除した作品は数えない", async () => {
    addSketch("w-hidden", "unlisted");
    addSketch("w-deleted", "public", 1);
    addEntry("c-open", "w-hidden", { exposed: false });
    addEntry("c-open", "w-deleted");

    expect(await works()).toBe(0);
  });

  it("準備中の回の作品と、主催だけの回のメンバーの作品は数えず、主催だけの回のピックは数える", async () => {
    addCollection("c-draft", "s-works", { draft: true });
    addCollection("c-hosts", "s-works", { hostsOnly: true });
    addSketch("w-in-draft", "public");
    addSketch("w-hosts-entry", "public");
    addSketch("w-hosts-pick", "public");
    addEntry("c-draft", "w-in-draft");
    addEntry("c-hosts", "w-hosts-entry");
    addEntry("c-hosts", "w-hosts-pick", { kind: "pick" });

    expect(await works()).toBe(1);
  });

  it("同じ作品が複数の回にあっても 1 と数える", async () => {
    addCollection("c-second", "s-works");
    addSketch("w-twice", "public");
    addEntry("c-open", "w-twice");
    addEntry("c-second", "w-twice");

    expect(await works()).toBe(1);
  });
});

describe("searchPublicStudios", () => {
  it("語をすべて題か説明に含むスタジオだけを返す (大文字小文字は区別しない)", async () => {
    addStudio("s-both", {
      title: "Generative 作品展",
      description: "冬の回",
    });
    addStudio("s-one", { title: "Generative 勉強会" });

    expect(
      (await searchPublicStudios(db, ["generative", "冬の"], NOW, LIMIT)).map(
        (studio) => studio.id
      )
    ).toEqual(["s-both"]);
    expect(
      (await searchPublicStudios(db, ["generative"], NOW, LIMIT)).map(
        (studio) => studio.id
      )
    ).toEqual(expect.arrayContaining(["s-both", "s-one"]));
  });

  it("一覧に載らないスタジオは検索にも出ない", async () => {
    addStudio("s-unlisted", { title: "探す", visibility: "unlisted" });
    addStudio("s-hidden", { title: "探す", hold: "hidden" });

    expect(await searchPublicStudios(db, ["探す"], NOW, LIMIT)).toEqual([]);
  });

  it("% と _ と \\ は字として扱う", async () => {
    addStudio("s-percent", { title: "100% p5" });
    addStudio("s-plain", { title: "100 p5" });
    addStudio("s-underscore", { title: "a_b" });
    addStudio("s-axb", { title: "axb" });

    const ids = async (term: string) =>
      (await searchPublicStudios(db, [term], NOW, LIMIT)).map(
        (studio) => studio.id
      );
    expect(await ids("100%")).toEqual(["s-percent"]);
    expect(await ids("a_b")).toEqual(["s-underscore"]);
    expect(await ids("\\")).toEqual([]);
  });

  it("語が無ければ何も引かない", async () => {
    addStudio("s-any");

    expect(await searchPublicStudios(db, [], NOW, LIMIT)).toEqual([]);
  });
});
