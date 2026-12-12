#!/usr/bin/env node
// ADR の書式を検査する (#246 / #603。ADR 0000 の追記・ADR 0113)。
//
// 1. 状態の語彙 — docs/decisions/NNNN-*.md のすべてについて、`## 状態` の節の最初の行が
//    試行 / 採用 / 廃止 / 置換 のどれかで始まること。試行は始めた日を `試行 (YYYY-MM-DD)` で書く
//    (滞留を数えるため)。日付や補足 (「。#N で決めた」) は語のあとに続けてよい
// 2. 「関係する ADR」の節 — 番号が RELATED_SECTION_SINCE 以上の ADR に、行頭がちょうど
//    `## 関係する ADR` の見出しがあること。既存の ADR (番号がそれより前) には遡って求めない
//
// 守れていなければ、ファイル名と直し方を出して非 0 で終わる。
//
// なぜ要るか: 並行して ADR が増える中で、書いた時点で無かった決定と後から食い違う
// (ADR 0037 の決定 5 が、先に入っていた ADR 0033 の決定 6 と食い違った — #205)。
// 突き合わせたかどうかは節の有無でしか機械に見えない。中身 (矛盾しないか・覆すか) は
// 書いた人と読む人が見る。探すのは `npm run adr:related -- <語>...`。
// 状態の語彙は、見た目の ADR を「試行」で起こして数日使ってから「採用」にする進め方 (ADR 0113)
// の土台で、語が揺れると試行のまま残っている ADR を数えられない。
//
// `--stale-trials=<日数>` を付けると、上に加えて、始めた日からその日数以上たった「試行」を挙げて
// 失敗する。PR の ci-gate ではなく週次の freshness が回す (日がたつだけで PR が赤くならないように。
// ADR 0074 の決定 5 と同じ考え)。`--today=YYYY-MM-DD` は今日の日付の差し替え (テスト用)。
//
// 使い方: node scripts/check-adr-format.mjs [--stale-trials=<日数>] [--today=YYYY-MM-DD] [リポジトリのルート]
// (ルートの省略時はこのスクリプトの 1 つ上。テストは一時ディレクトリを渡す)

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** 「関係する ADR」の節を求める最初の ADR の番号。これより前の ADR は節が無くてよい。 */
const RELATED_SECTION_SINCE = 49;

/** 求める見出し (行全体。前後の空白は無視する)。 */
const HEADING = "## 関係する ADR";

/** 状態の節の見出し。 */
const STATE_HEADING = "## 状態";

/** 状態の語彙 (ADR 0000 の追記)。 */
const STATES = ["試行", "採用", "廃止", "置換"];

/** 状態の行の頭。語のすぐあとは行末・空白・括弧・句読点・ダッシュに限る (「採用済み」を通さない)。 */
const STATE_LINE = new RegExp(`^(${STATES.join("|")})(?=$|[\\s(（。、—:：])`);

/** 試行の行の頭。始めた日を必ず書く。 */
const TRIAL_LINE = /^試行 \((\d{4}-\d{2}-\d{2})\)/;

/** ファイル名先頭の 4 桁の番号 (`NNNN-`)。 */
const NUMBERED = /^(\d{4})-.*\.md$/;

const USAGE =
  "使い方: node scripts/check-adr-format.mjs [--stale-trials=<日数>] [--today=YYYY-MM-DD] [リポジトリのルート]";

/** @param {string} message */
function usageError(message) {
  console.error(`${message}\n${USAGE}`);
  process.exit(2);
}

let staleDays = null;
let today = new Date().toISOString().slice(0, 10);
let rootArg = null;
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith("--stale-trials=")) {
    const value = arg.slice("--stale-trials=".length);
    if (!/^\d+$/.test(value))
      usageError(`--stale-trials の日数が数でない: ${value}`);
    staleDays = Number(value);
  } else if (arg.startsWith("--today=")) {
    today = arg.slice("--today=".length);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(today))
      usageError(`--today が日付でない: ${today}`);
  } else if (arg.startsWith("--")) {
    usageError(`知らないオプション: ${arg}`);
  } else {
    rootArg = arg;
  }
}

const root = resolve(
  rootArg ?? join(dirname(fileURLToPath(import.meta.url)), "..")
);
const dir = join(root, "docs/decisions");

const adrs = readdirSync(dir, { withFileTypes: true })
  .filter((e) => e.isFile())
  .map((e) => e.name)
  .map((name) => ({ name, match: NUMBERED.exec(name) }))
  .filter(({ match }) => match !== null)
  .map(({ name, match }) => ({
    name,
    number: Number(match[1]),
    lines: readFileSync(join(dir, name), "utf8").split(/\r?\n/),
  }))
  .sort((a, b) => a.name.localeCompare(b.name));

/**
 * 状態の節の最初の行 (空行を飛ばす)。節が無いか、次の見出しまで空なら null。
 * @param {string[]} lines
 */
function stateLine(lines) {
  const start = lines.findIndex((line) => line.trim() === STATE_HEADING);
  if (start === -1) return null;
  for (const line of lines.slice(start + 1)) {
    const text = line.trim();
    if (text === "") continue;
    return text.startsWith("#") ? null : text;
  }
  return null;
}

/** @type {string[]} */
const problems = [];
/** @type {{ name: string, since: string, days: number }[]} */
const trials = [];

for (const { name, number, lines } of adrs) {
  const state = stateLine(lines);
  if (state === null) {
    problems.push(
      `NG: docs/decisions/${name} に「${STATE_HEADING}」の節が無い (または中身が空)`
    );
  } else if (!STATE_LINE.test(state)) {
    problems.push(
      `NG: docs/decisions/${name} の状態が語彙 (${STATES.join(" / ")}) で始まっていない: ${state}`
    );
  } else if (state.startsWith("試行")) {
    const trial = TRIAL_LINE.exec(state);
    if (trial === null) {
      problems.push(
        `NG: docs/decisions/${name} の試行に始めた日が無い (「試行 (YYYY-MM-DD)」と書く): ${state}`
      );
    } else {
      const days = Math.round(
        (Date.parse(`${today}T00:00:00Z`) -
          Date.parse(`${trial[1]}T00:00:00Z`)) /
          86_400_000
      );
      trials.push({ name, since: trial[1], days });
    }
  }

  if (
    number >= RELATED_SECTION_SINCE &&
    !lines.some((line) => line.trim() === HEADING)
  ) {
    problems.push(`NG: docs/decisions/${name} に「${HEADING}」の節が無い`);
  }
}

const stale =
  staleDays === null ? [] : trials.filter(({ days }) => days >= staleDays);
for (const { name, since, days } of stale) {
  problems.push(
    `NG: docs/decisions/${name} は試行のまま ${days} 日たった (${since} から)。` +
      "採用にするか、試行中に改訂するか、廃止する (ADR 0113)"
  );
}

if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  console.error(
    "書き方は ADR 0000 (状態の語彙と「関係する ADR」の追記)。関係する ADR は " +
      "`npm run adr:related -- <語>...` で探し、決定ごとに「矛盾しない / 覆す (理由)」を書くこと"
  );
  process.exit(1);
}

const since = String(RELATED_SECTION_SINCE).padStart(4, "0");
console.log(
  `OK: ADR ${adrs.length} 件の状態が語彙どおりで、${since} 以降に「${HEADING}」の節がある` +
    (staleDays === null
      ? ""
      : `。試行 ${trials.length} 件のうち ${staleDays} 日を過ぎたものは無い`)
);
