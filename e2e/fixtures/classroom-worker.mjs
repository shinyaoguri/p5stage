// 計測専用の Worker。ビルド後の entry.mjs の横でだけ動かす。使うのは CLASSROOM=1 の wrangler dev と、
// 合成データだけを持つ `npm run measure:class` (scripts/measure-class.ts)。
import { withEnv } from "cloudflare:workers";
import worker from "./entry.mjs";
export * from "./entry.mjs";

// 公開ページで使う D1 の read と R2 の get を数える。SQL や投稿本文は記録しない。
function measured(target, overrides) {
  return new Proxy(target, {
    get(obj, name) {
      if (Object.hasOwn(overrides, name)) return overrides[name];
      const value = Reflect.get(obj, name, obj);
      return typeof value === "function" ? value.bind(obj) : value;
    },
  });
}

/* ---- measure:class だけが使う口。LOAD_KEY を渡した Worker でだけ開く ---- */

// 作品ごとに作者を分ける (新着は作者ごとに数を絞るので、1 人だと一覧が短くなる)。
const loadUser = (i) => 801000 + i;
const loadGist = (i) => "8010" + String(i).padStart(28, "0");
const loadRevision = () =>
  [...crypto.getRandomValues(new Uint8Array(20))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

/**
 * 合言葉の無い要求を断り、手元の本体への要求に書き換える。本体は決めた環境のオリジンでしか動かない
 * (`checkOrigins`) ので、どこに置いても「手元」として動かす。GitHub の宛先もループバックになり、
 * Cloudflare の上からは誰にも届かない。
 */
async function prepareLoad(request, env) {
  if (request.headers.get("X-Load-Key") !== env.LOAD_KEY)
    return new Response(null, { status: 404 });
  const url = new URL(request.url);
  if (url.pathname === "/__load/seed")
    return Response.json(await seedLoad(env, url.searchParams));
  if (url.pathname === "/__load/save")
    return Response.json(await saveLoad(env, url.searchParams.get("sketch")));
  if (url.pathname === "/__load/clear")
    return Response.json(await clearLoad(env));
  const headers = new Headers(request.headers);
  headers.delete("X-Load-Key");
  headers.set("Origin", env.PUBLIC_WEB_ORIGIN);
  return new Request(
    new URL(url.pathname + url.search, env.PUBLIC_WEB_ORIGIN),
    new Request(request, { headers })
  );
}

function putLoad(env, gist, revision, n) {
  const code =
    "function setup() {\n  createCanvas(400, 400);\n}\n\nfunction draw() {\n  background(" +
    (n % 256) +
    ");\n" +
    "  circle(mouseX, mouseY, 40);\n".repeat(60) +
    "}\n";
  return env.CONTENT.put(
    "gists/" + gist + "/" + revision + ".json",
    JSON.stringify({
      "index.html":
        '<!doctype html><html><body><script src="sketch.js"></script></body></html>',
      "style.css": "body { margin: 0; }",
      "sketch.js": code,
    })
  );
}

/** 公開の作品を並べ、先頭の作品だけに授業 1 回ぶんの版の履歴を持たせる。 */
async function seedLoad(env, query) {
  const works = Number(query.get("works"));
  const history = Number(query.get("history"));
  const now = Date.now();
  const seeded = [];
  for (let i = 0; i < works; i++) {
    const id = "LoadSketch" + String(i).padStart(6, "0");
    const gist = loadGist(i);
    const revision = loadRevision();
    await putLoad(env, gist, revision, i);
    const old = Array.from({ length: i === 0 ? history : 0 }, loadRevision);
    const insert = env.DB.prepare(
      "INSERT INTO gist_revisions (gist_id, revision, created_at) VALUES (?, ?, ?)"
    );
    const author = "load-" + i;
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO users (id, login, avatar_url, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)"
      ).bind(loadUser(i), author, now, now),
      env.DB.prepare(
        `INSERT INTO sketches (id, owner_id, gist_id, title, description, visibility, created_at,
           updated_at, current_revision, published_revision, sealed_through, revision_etag,
           revision_checked_at)
         VALUES (?, ?, ?, ?, '', 'public', ?, ?, ?, ?, ?, '"load"', ?)`
      ).bind(
        id,
        loadUser(i),
        gist,
        "Load " + i,
        now,
        now,
        revision,
        revision,
        now,
        // 作品の再検証 (GitHub への照会) を起こさない
        now + 86400000
      ),
      insert.bind(gist, revision, now),
      // 10 秒ごとに実行した回。新しい順
      ...old.map((r, k) => insert.bind(gist, r, now - (k + 1) * 10000)),
    ]);
    seeded.push({
      id,
      author,
      revision,
    });
  }
  return { works: seeded };
}

/** Gist への書き込みを除いた保存。コピーを置き、指す版を進め、開いている人へ知らせる。 */
async function saveLoad(env, id) {
  const sketch = await env.DB.prepare(
    "SELECT gist_id FROM sketches WHERE id = ? AND owner_id >= ?"
  )
    .bind(id, loadUser(0))
    .first();
  if (sketch === null) throw new Error("unknown sketch");
  const now = Date.now();
  const revision = loadRevision();
  await putLoad(env, sketch.gist_id, revision, now);
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO gist_revisions (gist_id, revision, created_at) VALUES (?, ?, ?)"
    ).bind(sketch.gist_id, revision, now),
    env.DB.prepare(
      "UPDATE sketches SET current_revision = ?, published_revision = ?, sealed_through = ?, updated_at = ? WHERE id = ?"
    ).bind(revision, revision, now, now, id),
  ]);
  await env.SKETCH_CHANNEL.getByName(id).publish(revision);
  return { revision };
}

/** R2 のバケットは空でないと消せない。 */
async function clearLoad(env) {
  let deleted = 0;
  for (const bucket of [env.CONTENT, env.BLOBS]) {
    for (;;) {
      const { objects } = await bucket.list({ limit: 1000 });
      if (objects.length === 0) break;
      await bucket.delete(objects.map((o) => o.key));
      deleted += objects.length;
    }
  }
  return { deleted };
}

export default {
  ...worker,
  async fetch(request, env, ctx) {
    const colo = request.cf?.colo;
    if (env.LOAD_KEY) {
      const ready = await prepareLoad(request, env);
      if (ready instanceof Response) return ready;
      request = ready;
    }
    if (
      request.headers.has("Upgrade") ||
      request.method !== "GET" ||
      request.url.includes("/api/auth/")
    )
      return worker.fetch(request, env, ctx);
    // ms は D1 の中の処理、wait は往復を含めて待った時間 (どちらも合計)。at は応答した場所と D1 の場所。
    const counts = { reads: 0, rows: 0, tags: 0, gets: 0, ms: 0, wait: 0 };
    const started = Date.now();
    counts.at = colo ?? "local"; // ヘッダーに載せるので ASCII だけ
    function statement(sql, s) {
      async function run(method, args) {
        const asked = Date.now();
        const result = await s[method](...args);
        counts.wait += Date.now() - asked;
        counts.reads++;
        if (result.meta.served_by_region)
          counts.at = colo + " > D1 " + result.meta.served_by_region;
        counts.rows += result.meta.rows_read;
        counts.ms += result.meta.duration;
        if (sql.includes("GROUP BY t.tag")) counts.tags++;
        return result.results;
      }
      return measured(s, {
        bind: (...args) => statement(sql, s.bind(...args)),
        all: async (...args) => ({
          results: await run("all", args),
          success: true,
        }),
        first: async (column) => {
          const [row] = await run("all", []);
          if (!row) return null;
          return column === undefined ? row : row[column];
        },
      });
    }
    const bucket = (b) =>
      measured(b, {
        get(...args) {
          counts.gets++;
          return b.get(...args);
        },
      });
    const bindings = {
      ...env,
      DB: measured(env.DB, {
        prepare: (sql) => statement(sql, env.DB.prepare(sql)),
      }),
      CONTENT: bucket(env.CONTENT),
      BLOBS: bucket(env.BLOBS),
    };
    const response = await withEnv(bindings, () =>
      worker.fetch(request, bindings, ctx)
    );
    counts.worker = Date.now() - started;
    const headers = new Headers(response.headers);
    headers.set("X-Test-Reads", JSON.stringify(counts));
    return new Response(response.body, { status: response.status, headers });
  },
};
