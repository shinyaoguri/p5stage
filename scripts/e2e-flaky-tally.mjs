#!/usr/bin/env node
// 直近の E2E の揺れをテストごとに数え、隔離の候補を挙げる (#601 / ADR 0104 の決定 4)。
//
// 元は CI の e2e ジョブが残す artifact `e2e-flaky-<番号>` (scripts/e2e-flaky-report.mjs の `--json`)。
// 揺れも失敗も無い回は artifact が残らないので、落としてくるのは何か起きた回だけ。
//
// 数えるもの (1 回の CI で同じテストは 1 回まで):
//   - 再試行で通った回 (flaky) … main でも PR でも
//   - main で落ちた回 (failed) … main の回し直しで通った回もここに入る
// PR で落ちた回は数えない。その PR が持ち込んだ不具合のことがある。
//
// 使い方 (freshness.yml の週次と、手元で):
//   GH_TOKEN=... node scripts/e2e-flaky-tally.mjs <owner/repo> [--days 7] [--threshold 3]
// テストは gh を呼ばずに `--entries-json <ファイル>` で、落としてきた後の形を渡す。
//
// 終了コード: 候補 (しきい値以上) があれば 1、無ければ 0、使い方の誤りは 2。

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** 分割前の記録も保存期間中は同じ週に入るので、両方の名前を拾う。 */
export function isFlakyArtifact(name) {
  return /^e2e-flaky(?:-[1-9][0-9]*)?$/.test(name);
}

/**
 * @typedef {{ status: "flaky" | "failed", title: string, file: string, line?: number }} UnstableTest
 * @typedef {{ runId: number, onMain: boolean, createdAt: string, tests: UnstableTest[] }} Entry
 * @typedef {{
 *   title: string,
 *   file: string,
 *   line: number,
 *   count: number,
 *   flaky: number,
 *   failedOnMain: number,
 *   lastSeen: string,
 * }} Tally
 */

/**
 * テストごとに数える。キーはファイルとテスト名 (行は編集でずれるので使わない。表示には最新の行を使う)。
 * @param {Entry[]} entries
 * @returns {Tally[]} 回数の多い順
 */
export function tally(entries) {
  /** @type {Map<string, Tally>} */
  const byTest = new Map();
  // 同じ run の複数の台に結果があっても、同じテストは 1 回まで。
  const seen = new Set();
  for (const entry of entries) {
    for (const test of entry.tests ?? []) {
      const counts =
        test.status === "flaky" || (test.status === "failed" && entry.onMain);
      const key = `${test.file}\u0000${test.title}`;
      const occurrence = String(entry.runId) + ":" + key;
      if (!counts || seen.has(occurrence)) continue;
      seen.add(occurrence);
      const t = byTest.get(key) ?? {
        title: test.title,
        file: test.file,
        line: test.line ?? 0,
        count: 0,
        flaky: 0,
        failedOnMain: 0,
        lastSeen: "",
      };
      t.count += 1;
      if (test.status === "flaky") t.flaky += 1;
      else t.failedOnMain += 1;
      if (entry.createdAt > t.lastSeen) {
        t.lastSeen = entry.createdAt;
        t.line = test.line ?? t.line;
      }
      byTest.set(key, t);
    }
  }
  return [...byTest.values()].sort(
    (a, b) =>
      b.count - a.count ||
      a.file.localeCompare(b.file) ||
      a.title.localeCompare(b.title)
  );
}

/**
 * Markdown の表のセルに入れられる形にする。`\` を先に逃がさないと、元からある `\|` が
 * `\\|` (逃がした `\` と裸の `|`) になって列が割れる。
 */
function cell(text) {
  return String(text)
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/\s*\n\s*/g, " ");
}

/**
 * @param {Tally[]} rows
 */
function table(rows) {
  return [
    "| 回数 | テスト | 場所 | 内訳 | 最後 |",
    "|---|---|---|---|---|",
    ...rows.map(
      (t) =>
        `| ${t.count} | ${cell(t.title)} | \`${cell(`${t.file}:${t.line}`)}\` | 揺れ ${t.flaky} / main で失敗 ${t.failedOnMain} | ${t.lastSeen.slice(0, 10)} |`
    ),
  ];
}

/** しきい値未満の表に載せる数。全件は手元で回せば見られる。 */
const BELOW_MAX = 10;

/**
 * @param {Tally[]} rows
 * @param {{ days: number, threshold: number, runs: number }} options
 */
export function render(rows, { days, threshold, runs }) {
  const candidates = rows.filter((t) => t.count >= threshold);
  const below = rows.filter((t) => t.count < threshold);
  const lines = [
    `直近 ${days} 日で揺れや失敗のあった CI: ${runs} 回 (artifact \`e2e-flaky-*\`)。`,
    "",
  ];
  if (candidates.length === 0) {
    lines.push(`隔離の候補 (${threshold} 回以上) は無い。`);
  } else {
    lines.push(
      `**隔離の候補 (${threshold} 回以上): ${candidates.length} 件** — \`@quarantine\` を付けて直す Issue を起こす (docs/development.md の E2E 節)`,
      "",
      ...table(candidates)
    );
  }
  if (below.length > 0) {
    lines.push(
      "",
      `${threshold} 回未満: ${below.length} 件${below.length > BELOW_MAX ? ` (多い順に ${BELOW_MAX} 件)` : ""}`,
      "",
      ...table(below.slice(0, BELOW_MAX))
    );
  }
  return `${lines.join("\n")}\n`;
}

/**
 * GitHub から直近の artifact を落としてきて読む。
 * @param {string} repo
 * @param {number} days
 * @returns {Entry[]}
 */
function collect(repo, days) {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const pages = JSON.parse(
    execFileSync(
      "gh",
      [
        "api",
        "--paginate",
        "--slurp",
        `repos/${repo}/actions/artifacts?per_page=100`,
      ],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
    )
  );
  const artifacts = pages
    .flatMap((p) => p.artifacts ?? [])
    .filter(
      (a) => isFlakyArtifact(a.name) && !a.expired && a.created_at >= since
    );

  const dir = mkdtempSync(join(tmpdir(), "e2e-flaky-tally-"));
  try {
    /** @type {Entry[]} */
    const entries = [];
    for (const a of artifacts) {
      const run = a.workflow_run ?? {};
      const out = join(dir, String(a.id));
      execFileSync(
        "gh",
        [
          "run",
          "download",
          String(run.id),
          "-R",
          repo,
          "-n",
          a.name,
          "-D",
          out,
        ],
        { stdio: ["ignore", "ignore", "inherit"] }
      );
      const file = join(out, "flaky.json");
      if (!existsSync(file)) continue;
      const { tests } = JSON.parse(readFileSync(file, "utf8"));
      entries.push({
        runId: run.id,
        // fork の PR の `main` ブランチを main と取り違えない
        onMain:
          run.head_branch === "main" &&
          run.head_repository_id === run.repository_id,
        createdAt: a.created_at,
        tests: tests ?? [],
      });
    }
    return entries;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function main() {
  const args = process.argv.slice(2);
  let repo;
  let entriesJson;
  let days = 7;
  let threshold = 3;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--days") days = Number(args[++i]);
    else if (arg === "--threshold") threshold = Number(args[++i]);
    else if (arg === "--entries-json") entriesJson = args[++i];
    else if (!arg.startsWith("--") && !repo) repo = arg;
    else {
      console.error(`知らない引数: ${arg}`);
      process.exit(2);
    }
  }
  if (
    (!repo && !entriesJson) ||
    !(days > 0) ||
    !(threshold > 0) ||
    !Number.isInteger(threshold)
  ) {
    console.error(
      "使い方: e2e-flaky-tally.mjs <owner/repo> [--days 7] [--threshold 3]"
    );
    process.exit(2);
  }

  const entries = entriesJson
    ? JSON.parse(readFileSync(entriesJson, "utf8"))
    : collect(repo, days);
  const rows = tally(entries);
  process.stdout.write(
    render(rows, {
      days,
      threshold,
      runs: new Set(entries.map((entry) => entry.runId)).size,
    })
  );
  process.exit(rows.some((t) => t.count >= threshold) ? 1 : 0);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
