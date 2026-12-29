import { expect, it } from "vitest";
import { readEnvironments } from "../../../scripts/environments";
import { clientSecretName } from "../src/lib/http/environment";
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

it("同じ作品 ID・作者・R2 キーでも Dev のライブ・回収・更新・削除は本番へ届かず、Beta の更新は届く", async () => {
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
    const key = await deriveTokenKey(
      "dummy-" + clientSecretName(web.vars.P5STAGE_ENVIRONMENT)
    );
    const session = await createSession(
      db,
      key,
      { id: 1, login: "author", avatarUrl: null },
      "dummy-token",
      1000
    );
    sql
      .prepare(
        "INSERT OR IGNORE INTO sketches (id,owner_id,title,description,visibility,created_at,updated_at,current_revision) VALUES (?,1,?,'','public',1,1,?)"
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
      { locale: "ja", base: "" },
      async () => new Response("html"),
      {
        cache: {
          match: async (req) => cache.get((req as Request).url)?.clone(),
          put: async (req, res) => {
            cache.set((req as Request).url, res);
          },
        },
        guide: { live: false, studios: false },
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
    // Beta と本番は、画面だけが別で保存先は同じ (ADR 1214)。
    expect(databases.size).toBe(2);
    expect(buckets.size).toBe(2);
    expect(cache.size).toBe(3);
    expect(buildSessionCookie(dev.session)).toMatch(
      /^__Host-.*; Path=\/; Secure;/
    );
    expect(buildSessionCookie(dev.session)).not.toContain("Domain=");
    expect(
      await readSession(dev.db, dev.key, dev.session, 1001)
    ).not.toBeNull();
    expect(await readSession(dev.db, prod.key, dev.session, 1001)).toBeNull();
    expect(await readSession(prod.db, prod.key, dev.session, 1001)).toBeNull();
    // 作者ごとの送信役は本番で動く。Beta でログインした人のトークンも同じ鍵で開く。
    expect(
      await readSession(prod.db, prod.key, beta.session, 1001)
    ).not.toBeNull();

    await updateSketch(dev.db, id, 1, { title: "dev update" }, 2000);
    await syncLiveSince(dev.db, id, true, 3000);
    expect(await getSketch(dev.db, id)).toMatchObject({
      title: "dev update",
      liveSince: 3000,
    });
    expect(
      (await sweepLiveFrames(dev.bucket, 1000 + LIVE_FRAME_TTL_MS)).deleted
    ).toBe(1);
    expect(dev.objects.size).toBe(0);
    await deleteSketch(dev.db, id, 1, 4000);
    expect(await getSketch(dev.db, id)).toBeNull();
    for (const other of [prod, beta]) {
      expect(await getSketch(other.db, id)).toMatchObject({
        title: "production",
        liveSince: null,
      });
      expect(other.objects.size).toBe(1);
    }

    await updateSketch(beta.db, id, 1, { title: "beta update" }, 5000);
    expect(await getSketch(prod.db, id)).toMatchObject({
      title: "beta update",
    });
  } finally {
    for (const sql of databases.values()) sql.close();
  }
});
