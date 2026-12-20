import { environmentOrigins, type Environment } from "@p5stage/shared";
import { afterEach, expect, it, vi } from "vitest";
import { createGist } from "../src/lib/github/gist";
import {
  discardNewGist,
  gistScope,
  matchesGist,
} from "../src/lib/sketches/gist-binding";
import {
  createSketch,
  getSketch,
  attachGist,
  deleteSketch,
} from "../src/lib/sketches/store";
import { storageEnvironment } from "../src/scripts/sketch/storage-notice";
import { writeGistTitle } from "../src/lib/sketches/gist-title";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const env = vi.hoisted((): Record<string, unknown> => ({}));
vi.mock("cloudflare:workers", () => ({ env }));
const sqlite: ReturnType<typeof migratedSqlite>[] = [];
afterEach(() => {
  for (const db of sqlite.splice(0)) db.close();
  vi.unstubAllGlobals();
});
const id = "DemoSketchId0001";
const ownerId = 42;
const gistId = "a".repeat(32);
const apiOrigin = "https://github.example";
function useEnvironment(name: Environment) {
  for (const key of Object.keys(env)) delete env[key];
  Object.assign(env, environmentOrigins(name), {
    GITHUB_CLIENT_ID: "test",
    PUBLIC_STATS_ORIGIN: "",
    PUBLIC_CF_WEB_ANALYTICS_TOKEN: "",
  });
  if (name !== "production") env.P5STAGE_ENVIRONMENT = name;
  env[
    name === "production"
      ? "GITHUB_CLIENT_SECRET"
      : name.toUpperCase() + "_GITHUB_CLIENT_SECRET"
  ] = "dummy-" + name;
}
function database() {
  const db = migratedSqlite();
  sqlite.push(db);
  db.exec(
    "INSERT INTO users(id, login, created_at, updated_at) VALUES (42,'author',1,1)"
  );
  db.prepare(
    "INSERT INTO sketches (id,owner_id,title,visibility,created_at,updated_at) VALUES (?,42,'Title','public',1,1)"
  ).run(id);
  return asD1(db);
}
function response(target: string, owner = ownerId) {
  return {
    id: target,
    owner: { id: owner },
    public: false,
    html_url: "https://gist.github.com/author/" + target,
    files: { "sketch.js": { content: "// same" } },
    history: [{ version: "b".repeat(40) }],
  };
}
const title = {
  apiOrigin,
  token: "dummy",
  gistId,
  ownerId,
  sketchId: id,
  title: "New",
  aiInvolvement: null,
};
it("同じ作品と作者でも保存先は3件に分かれ、別環境の ID や台帳を渡しても GitHub に送らない", async () => {
  const names = ["dev", "beta", "production"] as const;
  const saved = new Map<string, string>();
  const fetcher = vi.fn(async (_url: URL, init: RequestInit) => {
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body)).public).toBe(false);
    const target = String(saved.size + 1).repeat(32);
    saved.set(target, new Headers(init.headers).get("Authorization")!);
    return Response.json(response(target));
  });
  vi.stubGlobal("fetch", fetcher);
  const bindings = [];
  for (const name of names) {
    useEnvironment(name);
    const db = database();
    const created = await createGist({
      apiOrigin,
      ownerId,
      token: "token-" + name,
      description: "Title",
      files: { "sketch.js": { content: "// same" } },
      isPublic: false,
    });
    expect(await attachGist(db, id, ownerId, created.id, 2, gistScope())).toBe(
      true
    );
    expect(saved.get(created.id)).toContain("token-" + name);
    bindings.push({ db, name, gistId: created.id });
  }
  expect(saved.size).toBe(3);
  for (const source of bindings) {
    useEnvironment(source.name);
    env.DB = source.db;
    for (const target of bindings) {
      const subject = { id, ownerId, gistId: target.gistId };
      expect(await matchesGist(source.db, subject)).toBe(source === target);
      expect(await matchesGist(target.db, subject)).toBe(source === target);
      if (source !== target)
        await expect(
          writeGistTitle({ ...title, gistId: target.gistId })
        ).rejects.toThrow();
    }
    expect(
      await matchesGist(source.db, { id, ownerId: 43, gistId: source.gistId })
    ).toBe(false);
    expect(
      await matchesGist(source.db, {
        id: "another",
        ownerId,
        gistId: source.gistId,
      })
    ).toBe(false);
    if (source.name !== "production") {
      await deleteSketch(source.db, id, ownerId, 3);
      expect(
        await matchesGist(source.db, { id, ownerId, gistId: source.gistId })
      ).toBe(false);
    }
  }
  expect(fetcher).toHaveBeenCalledTimes(3);
});
it("移行前の対応は本番で維持し、Dev・Beta では採用しない", async () => {
  const db = database();
  sqlite[0]!.prepare("UPDATE sketches SET gist_id=?").run(gistId);
  for (const name of ["production", "dev", "beta"] as const) {
    useEnvironment(name);
    env.DB = db;
    const methods: string[] = [];
    vi.stubGlobal("fetch", async (_url: URL, init: RequestInit) => {
      methods.push(init.method!);
      return Response.json(response(gistId));
    });
    if (name === "production") {
      await writeGistTitle(title);
      expect(methods).toEqual(["GET", "PATCH"]);
    } else {
      await expect(writeGistTitle(title)).rejects.toThrow();
      expect(methods).toEqual([]);
    }
  }
});
it("GitHub が違う所有者や ID を返した場合、タイトルを上書きしない", async () => {
  useEnvironment("dev");
  const db = database();
  env.DB = db;
  await attachGist(db, id, ownerId, gistId, 2, gistScope());
  for (const body of [
    response(gistId, 43),
    response("c".repeat(32)),
    { ...response(gistId), owner: undefined },
  ]) {
    const f = vi.fn(async () => Response.json(body));
    vi.stubGlobal("fetch", f);
    await expect(writeGistTitle(title)).rejects.toThrow();
    expect(f).toHaveBeenCalledTimes(1);
  }
});

it("Beta からコードだけを退避し、本番の別作品に保存しても双方の既存作品は変わらない", async () => {
  const beta = database();
  const production = database();
  useEnvironment("beta");
  await attachGist(beta, id, ownerId, gistId, 2, gistScope());
  const source = await getSketch(beta, id);
  const code = response(gistId).files["sketch.js"].content;
  useEnvironment("production");
  const original = "b".repeat(32);
  await attachGist(production, id, ownerId, original, 2, gistScope());
  const existing = await getSketch(production, id);
  const copy = await createSketch(
    production,
    ownerId,
    { title: "Copy", description: "", visibility: "unlisted" },
    3
  );
  const next = "c".repeat(32);
  const request = vi.fn(async (_url: URL, init: RequestInit) => {
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("manual");
    expect(JSON.parse(String(init.body))).toEqual({
      public: false,
      description: "Copy",
      files: { "sketch.js": { content: code } },
    });
    expect(new Headers(init.headers).get("Authorization")).toContain(
      "prod-only"
    );
    return Response.json(response(next));
  });
  vi.stubGlobal("fetch", request);
  const created = await createGist({
    apiOrigin,
    ownerId,
    token: "prod-only",
    description: copy.title,
    files: { "sketch.js": { content: code } },
    isPublic: false,
  });
  expect(
    await attachGist(production, copy.id, ownerId, created.id, 4, gistScope())
  ).toBe(true);
  expect(await getSketch(production, copy.id)).toMatchObject({
    gistId: next,
    currentRevision: null,
    forkedFromSketchId: null,
  });
  expect(await getSketch(production, id)).toEqual(existing);
  expect(await getSketch(beta, id)).toEqual(source);
  expect(request).toHaveBeenCalledTimes(1);
});

it("作成応答の作者・ID・secret を確認できないときは登録しない", async () => {
  for (const body of [
    response(gistId, 43),
    response("bad/id"),
    { ...response(gistId), public: true },
    { ...response(gistId), public: undefined },
  ]) {
    vi.stubGlobal("fetch", async () => Response.json(body));
    await expect(
      createGist({
        apiOrigin,
        ownerId,
        token: "dummy",
        description: "Title",
        files: { "sketch.js": { content: "// test" } },
        isPublic: false,
      })
    ).rejects.toThrow();
  }
});

it("作成競合の後始末は、登録済み・作品削除後の Gist に触れない", async () => {
  useEnvironment("beta");
  const db = database();
  const request = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", request);
  await attachGist(db, id, ownerId, gistId, 2, gistScope());
  await discardNewGist(db, apiOrigin, "dummy", gistId);
  await deleteSketch(db, id, ownerId, 3);
  await discardNewGist(db, apiOrigin, "dummy", gistId);
  expect(request).not.toHaveBeenCalled();
  await discardNewGist(db, apiOrigin, "dummy", "c".repeat(32));
  expect(request).toHaveBeenCalledTimes(1);
});

it("不正な環境設定で本番の保存先に切り替わらない", () => {
  useEnvironment("dev");
  env.GITHUB_CLIENT_SECRET = "unexpected";
  expect(gistScope).toThrow();
  expect(
    ["dev", "beta", "production"].map((name) =>
      storageEnvironment(
        environmentOrigins(name as Environment).PUBLIC_WEB_ORIGIN
      )
    )
  ).toEqual(["Dev", "Beta", "本番"]);
});
