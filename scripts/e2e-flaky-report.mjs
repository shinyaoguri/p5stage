#!/usr/bin/env node
// Playwright の JSON reporter の結果から、揺れた (flaky) テストと落ちた (failed) テストを抜き出す (#601)。
//
// CI の `retries: 1` は 1 回目に落ちたテストを再試行するので、ジョブが green でも揺れは起きている。
// 揺れの量を見えるようにして、どのテストから直すかを決められるようにする。
//
// - 標準出力: ジョブの summary に足す Markdown (揺れ・失敗の表)
// - `--json <ファイル>`: 抜き出したテストの一覧 (揺れも失敗も無い回は書かない)。CI は artifact
//   `e2e-flaky-<番号>` に残し、回数を数える元にする (scripts/e2e-flaky-tally.mjs)
//
// 使い方 (ci.yml の e2e ジョブから):
//   node scripts/e2e-flaky-report.mjs <results.json> [--title <見出し>] [--json <出力>]
//
// 結果のファイルが無い (サーバの起動で落ちて reporter が書く前に止まった など) ときも、
// summary にその旨を書いて 0 で終わる。ジョブの成否は E2E のステップが決める。

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * @typedef {{
 *   status: "flaky" | "failed",
 *   title: string,
 *   file: string,
 *   line: number,
 *   attempts: number,
 *   error: string,
 * }} UnstableTest
 */

/** 色付けの制御文字 (Playwright のエラーメッセージに入る)。 */
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*m/g;

/** 表に載せるエラーの長さ。全文はログとトレースにある。 */
const ERROR_MAX = 120;

/**
 * エラーメッセージの最初の意味のある 1 行を、表に載る長さで返す。
 * @param {string | undefined} message
 */
export function firstErrorLine(message) {
  if (!message) return "";
  const line =
    message
      .replace(ANSI, "")
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l !== "") ?? "";
  return line.length > ERROR_MAX ? `${line.slice(0, ERROR_MAX - 1)}…` : line;
}

/**
 * spec のファイル名を、リポジトリのルートから見たパスにする。
 * JSON の `file` は testDir (config.rootDir) からの相対なので、config の置き場からの相対に直す。
 * @param {{ config?: { rootDir?: string, configFile?: string } }} report
 * @param {string} file
 */
function repoPath(report, file) {
  const rootDir = report.config?.rootDir;
  const configFile = report.config?.configFile;
  if (!rootDir || !configFile) return file;
  return relative(dirname(configFile), join(rootDir, file));
}

/**
 * 揺れた・落ちたテストを抜き出す。describe の題を含めたテスト名で並べる。
 * @param {any} report Playwright の JSON reporter の出力
 * @returns {UnstableTest[]}
 */
export function collectUnstable(report) {
  /** @type {UnstableTest[]} */
  const found = [];

  /**
   * @param {any} suite
   * @param {string[]} parents ファイル直下の suite (題がファイル名) は含めない
   */
  const walk = (suite, parents) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        if (test.status !== "flaky" && test.status !== "unexpected") continue;
        const results = test.results ?? [];
        const lastFailure = [...results]
          .reverse()
          .find((r) => r.status !== "passed" && r.status !== "skipped");
        found.push({
          status: test.status === "flaky" ? "flaky" : "failed",
          title: [...parents, spec.title].join(" › "),
          file: repoPath(report, spec.file ?? suite.file ?? ""),
          line: spec.line ?? 0,
          attempts: results.length,
          error: firstErrorLine(
            lastFailure?.error?.message ?? lastFailure?.status
          ),
        });
      }
    }
    for (const child of suite.suites ?? []) {
      walk(child, [...parents, child.title]);
    }
  };

  for (const fileSuite of report.suites ?? []) walk(fileSuite, []);

  // 落ちたものを先に、同じ種類の中は場所の順
  const order = { failed: 0, flaky: 1 };
  return found.sort(
    (a, b) =>
      order[a.status] - order[b.status] ||
      a.file.localeCompare(b.file) ||
      a.line - b.line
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
 * ジョブの summary に足す Markdown。
 * @param {any} report
 * @param {UnstableTest[]} unstable
 * @param {string} title
 */
export function renderMarkdown(report, unstable, title) {
  const stats = report.stats ?? {};
  const lines = [`### ${title}`, ""];
  lines.push(
    `通過 ${stats.expected ?? 0} / **揺れ ${stats.flaky ?? 0}** / **失敗 ${stats.unexpected ?? 0}** / スキップ ${stats.skipped ?? 0}`,
    ""
  );

  // テストの外で落ちたもの (webServer の起動・globalSetup・全体のタイムアウトなど)
  const globalErrors = (report.errors ?? [])
    .map((e) => firstErrorLine(e.message))
    .filter((m) => m !== "");
  if (globalErrors.length > 0) {
    lines.push("テストの外で起きたエラー:", "");
    for (const message of globalErrors) lines.push(`- ${message}`);
    lines.push("");
  }

  if (unstable.length === 0) {
    lines.push("揺れたテスト・落ちたテストは無い。");
    return `${lines.join("\n")}\n`;
  }

  lines.push(
    "| 結果 | テスト | 場所 | 試行 | 最後の失敗 |",
    "|---|---|---|---|---|"
  );
  for (const t of unstable) {
    const mark = t.status === "failed" ? "❌ 失敗" : "⚠️ 揺れ";
    lines.push(
      `| ${mark} | ${cell(t.title)} | \`${cell(`${t.file}:${t.line}`)}\` | ${t.attempts} | ${cell(t.error)} |`
    );
  }
  return `${lines.join("\n")}\n`;
}

function main() {
  const args = process.argv.slice(2);
  const input = args[0];
  let title = "E2E の揺れと失敗";
  let jsonOut;
  for (let i = 1; i < args.length; i += 2) {
    if (args[i] === "--title") title = args[i + 1];
    else if (args[i] === "--json") jsonOut = args[i + 1];
    else {
      console.error(`知らない引数: ${args[i]}`);
      process.exit(2);
    }
  }
  if (!input) {
    console.error(
      "使い方: e2e-flaky-report.mjs <results.json> [--title <見出し>] [--json <出力>]"
    );
    process.exit(2);
  }

  if (!existsSync(input)) {
    process.stdout.write(
      `### ${title}\n\n結果のファイル (\`${input}\`) が無い。テストが始まる前に止まった可能性がある (ログを見る)。\n`
    );
    return;
  }

  const report = JSON.parse(readFileSync(input, "utf8"));
  const unstable = collectUnstable(report);
  process.stdout.write(renderMarkdown(report, unstable, title));
  // 揺れも失敗も無い回は書かない (artifact も残らない)。数える側が、何も起きなかった回の
  // artifact まで落としてこなくて済むように (scripts/e2e-flaky-tally.mjs)。
  if (jsonOut && unstable.length > 0) {
    writeFileSync(
      jsonOut,
      `${JSON.stringify({ stats: report.stats ?? {}, tests: unstable }, null, 2)}\n`
    );
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
