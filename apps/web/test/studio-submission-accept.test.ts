/**
 * 提出は p5stage が受け付けた時刻と版で固定する (#1188 / #908 の案 C)。
 *
 * Gist へ後から送る作品 (ADR 0153) では、出した版が Gist に届くのが締切の後になりうる。出す API を
 * 実際のハンドラと D1 の文で呼び、次を確かめる。
 *
 * - 締切は受付の時刻で判定し、締切の後に Gist へ届いても遅刻にならない
 * - 出した直後に編集しても、出した版と時刻は変わらない
 * - 固定するのは作者が保存した最後の版。配信へ載せるのに失敗して `current_revision` が遅れていても、
 *   控えの末尾を固定し、候補も「出した版より新しい保存がある」と正しく言う
 * - 届いていない版は、主催の一括取得にだけ「まだ届いていない」と出る
 * - 受け付けられなかったら、成功と答えず、行も残さない
 */

import type { APIRoute } from "astro";
import { environmentOrigins } from "@p5stage/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as phases from "../src/lib/release/stages";
import {
  appendToOutbox,
  completeSync,
  startSync,
} from "../src/lib/sketches/gist-outbox";
import { parseCollectionInput } from "../src/lib/studios/input";
import {
  createCollection,
  createStudio,
  listGistCloneTargets,
  loadStudioPage,
  updateStudioGistClone,
} from "../src/lib/studios/store";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const env = vi.hoisted((): Record<string, unknown> => ({}));
vi.mock("cloudflare:workers", () => ({ env }));
const hurried: string[] = [];
vi.mock("../src/lib/sketches/push-save-flow", () => ({
  hurryRevision: async (_sketch: unknown, revision: string) => {
    hurried.push(revision);
  },
}));
let viewer = 0;
vi.mock("../src/lib/session/context", () => ({
  AuthConfigError: class extends Error {},
  currentSession: async () => ({
    user: { id: viewer, login: "u", avatarUrl: null },
  }),
}));

const entriesApi =
  await import("../src/pages/api/studios/[id]/collections/[cid]/entries/index");
const targetsApi = await import("../src/pages/api/studios/submit-targets");

const HOST = 1;
const MEMBER = 2;
const SKETCH = "memberSketch0001";
const GIST = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
/** Gist に届いている版・続けて保存した版・出した後に保存した版。 */
const SYNCED = "a".repeat(40);
const SAVED = "b".repeat(40);
const LATER = "c".repeat(40);
const DEADLINE = 1_800_000_000_000;

let sql: ReturnType<typeof migratedSqlite>;
let db: D1Database;
let studio: string;
let collection: string;

/** p5stage が版を受け取った (`pushRevision` の控えの分)。`delivered` なら配信の版も進む。 */
async function save(
  revision: string,
  parent: string,
  options: { delivered: boolean }
): Promise<void> {
  const added = await appendToOutbox(
    db,
    GIST,
    MEMBER,
    [
      {
        revision,
        parent,
        authorLogin: "member",
        committedAt: Date.now(),
        extras: { files: {}, kept: {} },
      },
    ],
    false
  );
  expect(added).toBe("added");
  sql
    .prepare(
      "INSERT INTO gist_revisions (gist_id, revision, created_at) VALUES (?, ?, ?)"
    )
    .run(GIST, revision, Date.now());
  if (options.delivered) {
    sql
      .prepare("UPDATE sketches SET current_revision = ? WHERE id = ?")
      .run(revision, SKETCH);
  }
}

async function submit(): Promise<Response> {
  const url = new URL("/api/studios", String(env.PUBLIC_WEB_ORIGIN));
  return (await entriesApi.POST({
    request: new Request(url, {
      method: "POST",
      headers: { Origin: url.origin },
      body: JSON.stringify({ sketch: SKETCH, gistCloneNotice: true }),
    }),
    url,
    params: { id: studio, cid: collection },
  } as unknown as Parameters<APIRoute>[0])) as Response;
}

/** エディタの候補が言う、この作品とコレクションの関係。 */
async function targetState(): Promise<string | undefined> {
  const url = new URL(
    `/api/studios/submit-targets?sketch=${SKETCH}`,
    String(env.PUBLIC_WEB_ORIGIN)
  );
  const response = (await targetsApi.GET({
    request: new Request(url),
    url,
    params: {},
  } as unknown as Parameters<APIRoute>[0])) as Response;
  const body = (await response.json()) as {
    studios: { collections: { state: string }[] }[];
  };
  return body.studios[0]?.collections[0]?.state;
}

/** 主催が見る、出された作品 1 件。 */
async function seenByHost() {
  const page = await loadStudioPage(db, studio, HOST);
  return page?.collections[0]?.entries[0];
}

async function pendingForClone(): Promise<boolean | undefined> {
  const listing = await listGistCloneTargets(db, studio, HOST, "production");
  if (listing.kind !== "ok") throw new Error(listing.kind);
  return listing.targets[0]?.pending;
}

beforeEach(async () => {
  // 提供している環境の応答を見る。今の段階は `release-access.test.ts` が固定する (#1168)。
  vi.spyOn(phases, "phaseOf").mockReturnValue("production");
  vi.useFakeTimers({ toFake: ["Date"], now: DEADLINE - 60_000 });
  hurried.length = 0;
  viewer = MEMBER;
  sql = migratedSqlite();
  db = asD1(sql);
  sql.exec(
    `INSERT INTO users (id,login,created_at,updated_at) VALUES
       (${HOST},'host',1,1),(${MEMBER},'member',1,1)`
  );
  Object.assign(env, environmentOrigins("production"), { DB: db });
  studio = (await createStudio(db, HOST, { title: "授業", description: "" }, 1))
    .studio.id;
  sql.exec(
    `INSERT INTO studio_members (studio_id,user_id,role,joined_at)
       VALUES ('${studio}',${MEMBER},'member',1)`
  );
  await updateStudioGistClone(db, studio, HOST, true, 1);
  const created = await createCollection(
    db,
    studio,
    HOST,
    parseCollectionInput(
      { title: "第 1 回", draft: false },
      String(env.PUBLIC_WEB_ORIGIN)
    ),
    1
  );
  collection = created?.id ?? "";
  sql.exec(
    `UPDATE studio_collections SET deadline_at = ${DEADLINE} WHERE id = '${collection}'`
  );
  sql.exec(
    `INSERT INTO sketches (id,owner_id,title,visibility,gist_id,current_revision,created_at,updated_at)
       VALUES ('${SKETCH}',${MEMBER},'作品','unlisted','${GIST}','${SYNCED}',1,1)`
  );
  await startSync(db, GIST, MEMBER, SYNCED, 1);
});
afterEach(() => {
  vi.useRealTimers();
  sql.close();
  for (const key of Object.keys(env)) delete env[key];
});

describe("提出の受付 (#1188)", () => {
  it("締切の前に受け付ければ、Gist に届くのが締切の後でも遅刻にならない", async () => {
    await save(SAVED, SYNCED, { delivered: true });
    vi.setSystemTime(DEADLINE);
    const response = await submit();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      kind: "entry",
      revision: SAVED,
      afterDeadline: false,
    });
    // 届くのを急がせるが、待たずに答えている。取得の一覧だけが、まだ届いていないと言う。
    expect(hurried).toEqual([SAVED]);
    expect(await pendingForClone()).toBe(true);

    vi.setSystemTime(DEADLINE + 3_600_000);
    await completeSync(db, GIST, SYNCED, [SAVED], Date.now());
    expect(await pendingForClone()).toBe(false);
    expect(await seenByHost()).toMatchObject({
      entry: { addedAt: DEADLINE, addedRevision: SAVED },
      afterDeadline: false,
    });
  });

  it("締切を 1 ミリ秒でも過ぎて受け付けたら締切後 (境界)", async () => {
    vi.setSystemTime(DEADLINE + 1);
    expect(await (await submit()).json()).toMatchObject({
      afterDeadline: true,
    });
    expect((await seenByHost())?.afterDeadline).toBe(true);
  });

  it("出した直後に編集しても、出した版と時刻は変わらない", async () => {
    await save(SAVED, SYNCED, { delivered: true });
    const at = Date.now();
    await submit();

    vi.setSystemTime(DEADLINE + 60_000);
    await save(LATER, SAVED, { delivered: true });
    await completeSync(db, GIST, SYNCED, [SAVED, LATER], Date.now());

    expect(await seenByHost()).toMatchObject({
      entry: { addedAt: at, addedRevision: SAVED },
      afterDeadline: false,
    });
    expect(await targetState()).toBe("stale");
  });

  it("配信の版が遅れていても、作者が保存した最後の版で固定する", async () => {
    // 版は受け取れたが、配信へ載せるのに失敗した (保存は成功と答えている)。
    await save(SAVED, SYNCED, { delivered: false });
    expect(await (await submit()).json()).toMatchObject({ revision: SAVED });
    expect((await seenByHost())?.entry.addedRevision).toBe(SAVED);
    expect(await targetState()).toBe("submitted");
  });

  it("配信の版が遅れたまま保存し直したら、出し直せる", async () => {
    await submit();
    expect(await targetState()).toBe("submitted");
    await save(SAVED, SYNCED, { delivered: false });
    expect(await targetState()).toBe("stale");
  });

  it("主催が他人の作品をピックに置くときは、配信に載った版のまま", async () => {
    await save(SAVED, SYNCED, { delivered: false });
    viewer = HOST;
    expect(await (await submit()).json()).toMatchObject({
      kind: "pick",
      revision: SYNCED,
    });
  });

  it("受け付けられなければ成功と答えず、行も残さない", async () => {
    sql.exec(
      `UPDATE studio_collections SET close_at_deadline = 1 WHERE id = '${collection}'`
    );
    vi.setSystemTime(DEADLINE + 1);
    const response = await submit();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "closed" });
    expect(await seenByHost()).toBeUndefined();
    expect(hurried).toEqual([]);
  });
});
