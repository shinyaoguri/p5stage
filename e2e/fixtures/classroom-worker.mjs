// CLASSROOM=1 の wrangler dev 専用。ビルド後の entry.mjs の横でだけ動かす。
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

export default {
  ...worker,
  async fetch(request, env, ctx) {
    if (
      request.headers.has("Upgrade") ||
      request.method !== "GET" ||
      request.url.includes("/api/auth/")
    )
      return worker.fetch(request, env, ctx);
    const counts = { reads: 0, rows: 0, tags: 0, gets: 0 };
    function statement(sql, s) {
      async function run(method, args) {
        const result = await s[method](...args);
        counts.reads++;
        counts.rows += result.meta.rows_read;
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
    const headers = new Headers(response.headers);
    headers.set("X-Test-Reads", JSON.stringify(counts));
    return new Response(response.body, { status: response.status, headers });
  },
};
