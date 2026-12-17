#!/usr/bin/env node
// 本体 (web) のビルド成果物の JS を、gzip 後の大きさで並べる (#18)。
//
// エディタページの初期表示を削る前に、**毎回同じ手順で比べられる数字**を出すためのもの。
// 削った前後で `--json` の出力を残し、`--compare` に前の分を渡すと差が出る。
//
//   npm run build
//   npm run measure:bundle                      # 表を出す
//   npm run measure:bundle -- --json before.json  # 数字を残す
//   npm run measure:bundle -- --compare before.json
//
// 数えるのは `apps/web/dist/client/_astro/` の `.js` (Vite が切ったチャンク)。名前の
// 末尾のハッシュは版ごとに変わるので、比べるときはハッシュを落とした名前で突き合わせる。
// gzip は Node 標準の zlib (既定の圧縮率)。配信時の Cloudflare の圧縮 (brotli など) とは
// 一致しないが、**前後の比較**には足りる。

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

/** 数える場所 (リポジトリのルートからの相対パス)。 */
const CHUNK_DIR = "apps/web/dist/client/_astro";

/**
 * チャンク名から版ごとに変わるハッシュを落とす。`ts.worker-DvEKW8Yk.js` → `ts.worker.js`。
 * Vite のハッシュは `-` か `.` の後ろの 8 文字 (英数・`_`・`-`)。
 * @param {string} name
 * @returns {string}
 */
export function stableName(name) {
  return name.replace(/[-.][A-Za-z0-9_-]{8}(?=\.js$)/, "");
}

/**
 * 大きさの一覧を、gzip の大きい順に並べて合計を付ける。
 * @param {{ name: string, raw: number, gzip: number }[]} chunks
 * @returns {{ chunks: { name: string, raw: number, gzip: number }[], total: { raw: number, gzip: number } }}
 */
export function summarize(chunks) {
  const sorted = [...chunks].sort(
    (a, b) => b.gzip - a.gzip || a.name.localeCompare(b.name)
  );
  const total = sorted.reduce(
    (sum, chunk) => ({ raw: sum.raw + chunk.raw, gzip: sum.gzip + chunk.gzip }),
    { raw: 0, gzip: 0 }
  );
  return { chunks: sorted, total };
}

/**
 * 前の計測と突き合わせる。名前はハッシュを落としたもので比べ、同じ名前が複数ある
 * ときは大きさを足す (Vite は中身の違う同名のチャンクを切ることがある)。
 * @param {{ name: string, gzip: number }[]} before
 * @param {{ name: string, gzip: number }[]} after
 * @returns {{ name: string, before: number, after: number, delta: number }[]}
 */
export function compare(before, after) {
  const group = (chunks) => {
    const map = new Map();
    for (const chunk of chunks) {
      const key = stableName(chunk.name);
      map.set(key, (map.get(key) ?? 0) + chunk.gzip);
    }
    return map;
  };
  const a = group(before);
  const b = group(after);
  const names = [...new Set([...a.keys(), ...b.keys()])];
  return names
    .map((name) => {
      const was = a.get(name) ?? 0;
      const now = b.get(name) ?? 0;
      return { name, before: was, after: now, delta: now - was };
    })
    .filter((row) => row.delta !== 0)
    .sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta));
}

/**
 * 大きさを KiB (1,024 バイト) で書く。`measure-entry.mjs` も同じ書き方を使う (#1007)。
 * @param {number} bytes
 * @returns {string}
 */
export function kib(bytes) {
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

/**
 * 差を KiB で書く。増えたときだけ `+` を付ける。
 * @param {number} bytes
 * @returns {string}
 */
export function signedKib(bytes) {
  return `${bytes > 0 ? "+" : ""}${kib(bytes)}`;
}

/**
 * ディレクトリのチャンクを読む。
 * @param {string} dir
 * @returns {{ name: string, raw: number, gzip: number }[]}
 */
function readChunks(dir) {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".js"))
    .filter((name) => statSync(join(dir, name)).isFile())
    .map((name) => {
      const content = readFileSync(join(dir, name));
      return {
        name,
        raw: content.byteLength,
        gzip: gzipSync(content).byteLength,
      };
    });
}

function parseArgs(argv) {
  const args = { json: null, compare: null, top: 15, root: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") args.json = argv[++i];
    else if (arg === "--compare") args.compare = argv[++i];
    else if (arg === "--top") args.top = Number(argv[++i]);
    else args.root = arg;
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const root =
    args.root ?? resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const dir = join(root, CHUNK_DIR);

  let chunks;
  try {
    chunks = readChunks(dir);
  } catch {
    console.error(
      `${CHUNK_DIR} を読めません。先に npm run build を走らせてください`
    );
    process.exit(1);
  }
  const summary = summarize(chunks);

  console.log(`| チャンク | gzip | raw |`);
  console.log(`|---|---:|---:|`);
  for (const chunk of summary.chunks.slice(0, args.top)) {
    console.log(
      `| ${stableName(chunk.name)} | ${kib(chunk.gzip)} | ${kib(chunk.raw)} |`
    );
  }
  const rest = summary.chunks.length - args.top;
  if (rest > 0) console.log(`| (他 ${rest} 個) | | |`);
  console.log(
    `| **合計 (${summary.chunks.length} 個)** | **${kib(summary.total.gzip)}** | **${kib(summary.total.raw)}** |`
  );

  if (args.compare !== null) {
    const before = JSON.parse(readFileSync(args.compare, "utf8"));
    const rows = compare(before.chunks, summary.chunks);
    console.log(`\n前回 (${args.compare}) との差 (gzip):\n`);
    if (rows.length === 0) console.log("差はありません");
    for (const row of rows) {
      console.log(
        `- ${row.name}: ${kib(row.before)} → ${kib(row.after)} (${signedKib(row.delta)})`
      );
    }
    console.log(
      `- 合計: ${kib(before.total.gzip)} → ${kib(summary.total.gzip)} (${signedKib(summary.total.gzip - before.total.gzip)})`
    );
  }

  if (args.json !== null) {
    writeFileSync(args.json, `${JSON.stringify(summary, null, 2)}\n`);
    console.log(`\n${args.json} に書きました`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
