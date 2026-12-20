import { expect, it } from "vitest";
import { readEnvironments } from "../../../scripts/environments";
import { negotiatePage } from "../src/lib/http/markdown-response";
import { syncLiveSince } from "../src/lib/live/presence-store";
import { liveFrameMeta, LIVE_FRAME_TTL_MS } from "../src/lib/live/live-frame";
import {
  putLiveFrame,
  sweepLiveFrames,
} from "../src/lib/live/live-frame-store";
import { deriveTokenKey } from "../src/lib/session/crypto";
import { buildSessionCookie } from "../src/lib/session/cookie";
import { createSession, readSession } from "../src/lib/session/store";
import {
  getSketch,
  updateSketch,
  deleteSketch,
} from "../src/lib/sketches/store";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const id = "E2EPublicSketch0";
const revision = "a".repeat(40);

function memoryBucket() {
  const objects = new Map<string, Record<string, string>>();
  return {
    objects,
    bucket: {
      async put(key: string, _bytes: unknown, options: R2PutOptions) {
        objects.set(key, options.customMetadata!);
      },
      async list() {
        return {
          truncated: false,
          objects: [...objects].map(([key, customMetadata]) => ({
            key,
            customMetadata,
          })),
        };
      },
      async delete(keys: string[]) {
        for (const key of keys) objects.delete(key);
      },
    } as unknown as R2Bucket,
  };
}

it("同じ作品 ID・作者・R2 キーでも Beta のライブ・回収・更新・削除がほかへ届かない", async () => {
  // ファイル名ではなく、実際に指定されたリソース ID を共有の索引にする。
  const configs = readEnvironments();
  const databases = new Map<string, ReturnType<typeof migratedSqlite>>();
  const buckets = new Map<string, ReturnType<typeof memoryBucket>>();
  const cache = new Map<string, Response>();
  async function setup(name: "production" | "beta" | "dev") {
    const { web } = configs[name];
    const database = web.d1_databases[0]!.database_id;
    const content = web.r2_buckets.find(
      (b) => b.binding === "CONTENT"
    )!.bucket_name;
    const sql = databases.get(database) ?? migratedSqlite();
    databases.set(database, sql);
    const storage = buckets.get(content) ?? memoryBucket();
    buckets.set(content, storage);
    const db = asD1(sql);
    const key = await deriveTokenKey("dummy-" + name);
    const session = await createSession(
      db,
      key,
      { id: 1, login: "author", avatarUrl: null },
      "dummy-token",
      1000
    );
    sql
      .prepare(
        "INSERT INTO sketches (id,owner_id,title,description,visibility,created_at,updated_at,current_revision) VALUES (?,1,?,'','public',1,1,?)"
      )
      .run(id, name, revision);
    await putLiveFrame(
      storage.bucket,
      id,
      new Uint8Array([1]),
      liveFrameMeta(revision, { key: "public:1", auto: false }, 1000)
    );
    const url = new URL("/@author/" + id, web.vars.PUBLIC_WEB_ORIGIN!);
    const page = await negotiatePage(
      new Request(url, { headers: { Accept: "text/markdown" } }),
      url,
      async () => new Response("html"),
      {
        cache: {
          match: async (req) => cache.get((req as Request).url)?.clone(),
          put: async (req, res) => {
            cache.set((req as Request).url, res);
          },
        },
        limiter: { limit: async () => ({ success: true }) },
        load: async () => ({ login: "author", title: name, description: "" }),
      }
    );
    expect(await page.text()).toContain("# " + name);
    return { db, key, session, ...storage };
  }
  try {
    const prod = await setup("production"),
      dev = await setup("dev"),
      beta = await setup("beta");
    expect(cache.size).toBe(3);
    expect(buildSessionCookie(beta.session)).toMatch(
      /^__Host-.*; Path=\/; Secure;/
    );
    expect(buildSessionCookie(beta.session)).not.toContain("Domain=");
    expect(
      await readSession(beta.db, beta.key, beta.session, 1001)
    ).not.toBeNull();
    expect(await readSession(beta.db, prod.key, beta.session, 1001)).toBeNull();
    expect(await readSession(prod.db, prod.key, beta.session, 1001)).toBeNull();
    await updateSketch(beta.db, id, 1, { title: "beta update" }, 2000);
    await syncLiveSince(beta.db, id, true, 3000);
    expect(await getSketch(beta.db, id)).toMatchObject({
      title: "beta update",
      liveSince: 3000,
    });
    expect(
      (await sweepLiveFrames(beta.bucket, 1000 + LIVE_FRAME_TTL_MS)).deleted
    ).toBe(1);
    expect(beta.objects.size).toBe(0);
    await deleteSketch(beta.db, id, 1, 4000);
    expect(await getSketch(beta.db, id)).toBeNull();
    for (const [title, other] of [
      ["dev", dev],
      ["production", prod],
    ] as const) {
      expect(await getSketch(other.db, id)).toMatchObject({
        title,
        liveSince: null,
      });
      expect(other.objects.size).toBe(1);
    }
  } finally {
    for (const sql of databases.values()) sql.close();
  }
});
