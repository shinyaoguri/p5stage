/**
 * 授業の一斉アクセスを、合成データだけの Worker で測る (`npm run measure:class` — #801)。
 *
 *   npm run measure:class                              # 手元の wrangler dev。50 → 100 → 500 人
 *   npm run measure:class -- --people 50 --skip-build  # 小さく速く
 *   npm run measure:class -- --cloudflare              # 測る間だけ Cloudflare に置いて測り、消す
 *   npm run measure:class -- --clean                   # 途中で止まって残ったものを消す
 *
 * `--cloudflare` は専用の Worker・D1・R2 を作り、終わったら消す。本番・Beta・Dev の保存先には
 * つながない (`isolatedConfig` が本体の設定から外す)。手順と費用は docs/operations.md の
 * 「授業の規模を測る」。
 */

import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import {
  DEFAULT_LIMITS,
  LOAD_HOST,
  percentile,
  runClassLoad,
  sendControl,
  type SceneResult,
  waitForRoute,
} from "./class-load.ts";
import {
  isolatedConfig,
  LOAD_BUCKETS,
  LOAD_NAME,
  LOCAL_ORIGIN,
} from "./class-load-config.ts";

const WEB = fileURLToPath(new URL("../apps/web/", import.meta.url));
const WRANGLER = fileURLToPath(
  new URL("../node_modules/.bin/wrangler", import.meta.url)
);
const SERVER = `${WEB}dist/server/`;
const CONFIG = `${SERVER}wrangler.load.json`;
const PERSIST = ".wrangler/class-load";

const { values } = parseArgs({
  options: {
    cloudflare: { type: "boolean", default: false },
    clean: { type: "boolean", default: false },
    "skip-build": { type: "boolean", default: false },
    people: { type: "string", default: "50,100,500" },
    "max-requests": {
      type: "string",
      default: String(DEFAULT_LIMITS.requests),
    },
    json: { type: "string" },
  },
});

const positive = (name: string, text: string) => {
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`--${name} は 1 以上の整数: ${text}`);
  }
  return value;
};

function run(
  command: string,
  args: readonly string[],
  { quiet = false, cwd = WEB } = {}
): string {
  return execFileSync(command, args, {
    cwd,
    encoding: "utf8",
    // 移行の一覧は、当てるたびに全部を書き直して出る。
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" },
    stdio: ["ignore", quiet ? "pipe" : "inherit", "inherit"],
  });
}
const wrangler = (args: readonly string[], quiet = false) =>
  run("npx", ["wrangler", ...args], { quiet });

/**
 * 保存先と Worker を作る・消す操作。本体の設定 (本番の名前を持つ) が見つからない場所で動かし、
 * 引数で渡した名前のほかに触れるものを無くす。
 */
const resources = (args: readonly string[], quiet = false) =>
  run(WRANGLER, args, { quiet, cwd: tmpdir() });

/** 失敗しても続ける後片付け。何が残ったかを言う。 */
function attempt(what: string, work: () => void): void {
  try {
    work();
  } catch {
    console.error(`消せませんでした (無ければ問題ない): ${what}`);
  }
}

/** 測るために作ったものだけを、決めた名前で消す。 */
function removeCloudflare(): void {
  attempt(`Worker ${LOAD_NAME}`, () =>
    resources(["delete", LOAD_NAME, "--force"])
  );
  attempt(`D1 ${LOAD_NAME}`, () =>
    resources(["d1", "delete", LOAD_NAME, "--skip-confirmation"])
  );
  for (const bucket of Object.values(LOAD_BUCKETS)) {
    attempt(`R2 ${bucket}`, () =>
      resources(["r2", "bucket", "delete", bucket])
    );
  }
}

function databaseId(): string {
  const list = JSON.parse(resources(["d1", "list", "--json"], true)) as {
    name: string;
    uuid: string;
  }[];
  const found = list.find((database) => database.name === LOAD_NAME);
  if (found === undefined) throw new Error(`D1 ${LOAD_NAME} が無い`);
  return found.uuid;
}

async function waitFor(origin: string, key: string): Promise<void> {
  const ready = await waitForRoute(async () => {
    const response = await fetch(`${origin}/robots.txt`, {
      headers: { "X-Load-Key": key },
      signal: AbortSignal.timeout(10_000),
    });
    await response.arrayBuffer();
    return response.headers.has("x-test-reads");
  });
  if (!ready) throw new Error(`${origin} の計測用 Worker が答えない`);
}

const table = (results: readonly SceneResult[]) =>
  [
    "| 場面 | 人数 | p50 (ms) | p95 (ms) | p99 (ms) | 失敗 | 要求 | 接続 | 要求 p50 (ms) | うち Worker | D1 問い合わせ | D1 行 | D1 (ms) | D1 往復 (ms/件) | R2 GET | 送る側の遅れ (ms) |",
    `|---|${"---:|".repeat(15)}`,
    ...results.map(
      (r) =>
        `| ${[r.scene, r.people, r.p50 ?? "—", r.p95 ?? "—", r.p99 ?? "—", r.failed, r.requests, r.sockets, r.requestP50 ?? "—", r.workerP50 ?? "—", r.d1Queries, r.d1Rows, r.d1Ms, r.d1Wait ?? "—", r.r2Gets, r.senderLag].join(" | ")} |`
    ),
  ].join("\n");

async function main(): Promise<void> {
  if (values.clean) return removeCloudflare();
  const people = values.people
    .split(",")
    .map((text) => positive("people", text));
  const limits = {
    ...DEFAULT_LIMITS,
    requests: positive("max-requests", values["max-requests"]),
  };

  if (!values["skip-build"]) {
    run("npm", [
      "run",
      "build",
      "--",
      "--config",
      "../../e2e/astro.config.mjs",
    ]);
  }
  copyFileSync(
    fileURLToPath(
      new URL("../e2e/fixtures/classroom-worker.mjs", import.meta.url)
    ),
    `${SERVER}classroom-worker.mjs`
  );
  const key = randomBytes(24).toString("hex");
  const built = JSON.parse(
    readFileSync(`${SERVER}wrangler.json`, "utf8")
  ) as Record<string, unknown>;
  const configure = (id: string) =>
    writeFileSync(
      CONFIG,
      JSON.stringify(isolatedConfig(built, { databaseId: id, key }))
    );

  const cpu: number[] = [];
  let origin = LOCAL_ORIGIN;
  let stop = () => {};
  try {
    if (values.cloudflare) {
      // 前の回の残りがあれば、ここで名前が重なって失敗する。中身を確かめて --clean で消す。
      resources(["d1", "create", LOAD_NAME, "--location", "apac"]);
      for (const bucket of Object.values(LOAD_BUCKETS)) {
        resources(["r2", "bucket", "create", bucket]);
      }
      configure(databaseId());
      wrangler([
        ...["d1", "migrations", "apply", LOAD_NAME, "--remote"],
        ...["--config", CONFIG],
      ]);
      wrangler(["deploy", "--config", CONFIG]);
      origin = `https://${LOAD_HOST}`;
      // Worker の CPU は応答からは分からない。ログの流れから読み取る (多いときは間引かれる)。
      const tail = spawn(
        "npx",
        ["wrangler", "tail", LOAD_NAME, "--format", "json"],
        { cwd: WEB, stdio: ["ignore", "pipe", "ignore"] }
      );
      tail.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        for (const [, time] of chunk.matchAll(/"cpuTime":\s*(\d+)/g)) {
          cpu.push(Number(time));
        }
      });
      stop = () => void tail.kill("SIGINT");
    } else {
      rmSync(`${WEB}${PERSIST}`, { recursive: true, force: true });
      configure("00000000-0000-4000-8000-000000000801");
      wrangler(
        [
          ...["d1", "migrations", "apply", LOAD_NAME, "--local"],
          ...["--persist-to", PERSIST, "--config", CONFIG],
        ],
        true
      );
      const dev = spawn(
        "npx",
        [
          ...["wrangler", "dev", "--config", CONFIG, "--persist-to", PERSIST],
          ...["--port", new URL(LOCAL_ORIGIN).port, "--log-level", "error"],
        ],
        {
          cwd: WEB,
          detached: true,
          env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
          stdio: ["ignore", "inherit", "inherit"],
        }
      );
      // npx の下の wrangler と workerd まで、まとめて止める。
      stop = () => {
        if (dev.pid !== undefined) process.kill(-dev.pid, "SIGTERM");
      };
    }
    await waitFor(origin, key);

    const { results, stopped, requests, places } = await runClassLoad({
      origin,
      key,
      people,
      limits,
      onScene: (r) =>
        console.error(
          `${r.people} 人 ${r.scene}: p95 ${r.p95 ?? "—"} ms、失敗 ${r.failed}${r.failed > 0 ? ` ${JSON.stringify(r.reasons)}` : ""}`
        ),
    });
    const place = values.cloudflare ? `Cloudflare (${LOAD_HOST})` : "手元";
    console.log(`\n# 授業の一斉アクセス — ${place}\n\n${table(results)}\n`);
    console.log(`送った要求と接続: ${requests}`);
    console.log(`応答した場所: ${JSON.stringify(places)}`);
    if (cpu.length > 0) {
      console.log(
        `Worker の CPU (読み取れた ${cpu.length} 件): p50 ${percentile(cpu, 0.5)} ms、p95 ${percentile(cpu, 0.95)} ms、p99 ${percentile(cpu, 0.99)} ms`
      );
    }
    if (stopped !== null) {
      console.log(`途中で止めた: ${stopped}`);
      process.exitCode = 1;
    }
    if (values.json !== undefined) {
      writeFileSync(
        values.json,
        `${JSON.stringify({ place, people, stopped, requests, places, cpu: cpu.length, results }, null, 2)}\n`
      );
    }
  } finally {
    if (values.cloudflare) {
      stop();
      // R2 は空でないと消せない。
      await sendControl(() =>
        fetch(`${origin}/__load/clear`, { headers: { "X-Load-Key": key } })
      ).catch(() => {});
      removeCloudflare();
    } else {
      stop();
    }
    rmSync(CONFIG, { force: true });
  }
}

await main();
