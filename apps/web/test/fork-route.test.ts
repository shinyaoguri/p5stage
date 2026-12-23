/**
 * 編集の途中の作品を、作者以外が派生させる (#1199)。
 *
 * 複製するのは作品の顔 (公開した版) の R2 のコピーで、コピーには「中身を読めなかったファイルが
 * あった」印が無い。欠けた派生を黙って作らないことを、実物のハンドラと D1 の文で確かめる。
 * 親の中身の読み方は 2 通りある: Gist の REST と、後から push する作品 (#1014) の同期の行。
 */

import { environmentOrigins } from "@p5stage/shared";
import type { APIRoute } from "astro";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { startSync } from "../src/lib/sketches/gist-outbox";
import { revisionKey } from "../src/lib/sketches/revision-store";
import { FakeGist, GIST_ID } from "./helpers/fake-gist";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const AUTHOR = 2;
const VIEWER = 4;
const SKETCH = "ForkRouteSketch1";
const CHILD_GIST = "f".repeat(32);

const env = vi.hoisted((): Record<string, unknown> => ({}));
vi.mock("cloudflare:workers", () => ({
  env,
  waitUntil: () => undefined,
  DurableObject: class {},
}));
vi.mock("../src/lib/session/context", () => ({
  AuthConfigError: class extends Error {},
  githubOrigins: () => ({ api: "https://github.test", web: "" }),
  currentSession: async () => ({
    user: { id: VIEWER, login: "viewer", avatarUrl: null },
    token: "dummy",
  }),
  viewerIdOf: async () => VIEWER,
}));

/** UTF-8 でない中身。REST からもテキストとしては読めない (#1187)。 */
const PHOTO = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff, 0x00]);
const FACE_FILES = {
  "index.html": "<!doctype html>\n<script src=sketch.js></script>\n",
  "sketch.js": "// FACE\n",
};
const EDITING_FILES = { ...FACE_FILES, "sketch.js": "// EDITING\n" };

let sql: ReturnType<typeof migratedSqlite>;
let bucket: Map<string, string>;
let gist: FakeGist;
/** 派生のために作られた Gist のファイル。 */
let created: Record<string, { content: string }>[];

beforeEach(() => {
  sql = migratedSqlite();
  bucket = new Map();
  created = [];
  gist = new FakeGist();
  Object.assign(env, environmentOrigins("production"), {
    DB: asD1(sql),
    CONTENT: {
      put: async (key: string, value: string) => void bucket.set(key, value),
      get: async (key: string) => {
        const value = bucket.get(key);
        return value === undefined ? null : { text: async () => value };
      },
    },
    SKETCH_CHANNEL: {
      idFromName: (name: string) => name,
      get: () => ({ fetch: async () => new Response(null) }),
    },
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (resource, init) => {
    const url = new URL(String(resource));
    if (init?.method !== "POST") return gist.rest(url, AUTHOR, init);
    const body = JSON.parse(String(init.body)) as {
      files: Record<string, { content: string }>;
    };
    created.push(body.files);
    return Response.json({
      id: CHILD_GIST,
      html_url: `https://github.test/${CHILD_GIST}`,
      public: false,
      owner: { id: VIEWER },
      history: [
        { version: "c".repeat(40), committed_at: "2026-12-23T00:00:00Z" },
      ],
    });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  sql.close();
  for (const key of Object.keys(env)) delete env[key];
});

type Edit = Parameters<FakeGist["edit"]>[0];

/** 公開した版 `face` の後に、まだ区切りの付いていない版 `editing` がある作品を置く。 */
function sketchInEditing(face: Edit, editing: Edit) {
  const published = gist.edit(face);
  const current = gist.edit(editing);
  // コピーに載るのは中身を読めたファイルだけ。
  bucket.set(revisionKey(GIST_ID, published), JSON.stringify(FACE_FILES));
  bucket.set(revisionKey(GIST_ID, current), JSON.stringify(EDITING_FILES));
  sql.exec(
    `INSERT INTO users (id, login, avatar_url, created_at, updated_at) VALUES
       (${AUTHOR}, 'author', NULL, 0, 0), (${VIEWER}, 'viewer', NULL, 0, 0);
     INSERT INTO sketches (id, owner_id, gist_id, title, visibility, current_revision, published_revision, created_at, updated_at)
       VALUES ('${SKETCH}', ${AUTHOR}, '${GIST_ID}', 't', 'public', '${current}', '${published}', 0, 0);`
  );
  return { published, current };
}

async function fork() {
  const { POST } =
    (await import("../src/pages/api/sketches/[id]/fork")) as unknown as {
      POST: APIRoute;
    };
  const url = new URL(
    `/api/sketches/${SKETCH}/fork`,
    String(env.PUBLIC_WEB_ORIGIN)
  );
  const request = new Request(url, {
    method: "POST",
    headers: { Origin: url.origin },
  });
  const response = (await POST({
    request,
    url,
    params: { id: SKETCH },
  } as unknown as Parameters<APIRoute>[0])) as Response;
  const body = (await response.json()) as { error?: string; message?: string };
  return { status: response.status, ...body };
}

const REFUSED = {
  status: 422,
  error: "incomplete",
  message: expect.stringContaining("photo.png") as unknown,
};

describe.each([
  { path: "Gist の REST で読む作品", syncing: false },
  { path: "Gist へ後から push する作品", syncing: true },
])("編集の途中の作品の派生: $path (#1199)", ({ syncing }) => {
  /** 後から push する作品なら、今の版から同期を始めておく。 */
  async function startIfSyncing(
    current: string,
    kept: Record<string, string> = {}
  ) {
    if (syncing) {
      await startSync(asD1(sql), GIST_ID, AUTHOR, current, 0, kept);
    }
  }

  it("中身を読めないファイルがあれば、公開した版を写すときも断り、何も作らない", async () => {
    const { current } = sketchInEditing(
      { ...FACE_FILES, "photo.png": PHOTO },
      EDITING_FILES
    );
    await startIfSyncing(current, { "photo.png": "d".repeat(40) });

    expect(await fork()).toMatchObject(REFUSED);
    expect(created).toEqual([]);
  });

  it("公開した版の後に足されただけでも断る (コピーからは見分けられない)", async () => {
    const { current } = sketchInEditing(FACE_FILES, {
      ...EDITING_FILES,
      "photo.png": PHOTO,
    });
    await startIfSyncing(current, { "photo.png": "d".repeat(40) });

    expect(await fork()).toMatchObject(REFUSED);
    expect(created).toEqual([]);
  });

  it("欠けが無ければ、公開した版を写した派生ができる", async () => {
    const { published, current } = sketchInEditing(FACE_FILES, EDITING_FILES);
    await startIfSyncing(current);

    expect(await fork()).toMatchObject({ status: 201 });
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      "index.html": { content: FACE_FILES["index.html"] },
      "sketch.js": { content: "// FACE\n" },
    });
    expect(
      sql
        .prepare(
          "SELECT forked_from_revision AS revision FROM sketches WHERE gist_id = ?"
        )
        .get(CHILD_GIST)
    ).toEqual({ revision: published });
  });
});
