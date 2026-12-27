// E2E の 1 台ぶんの担当を決め、Playwright の `--test-list` に渡す一覧を標準出力に書く (#1502)。
//
// 使い方 (ci.yml の e2e ジョブと同じ。手元で各台の担当を再現するときも):
//   node scripts/e2e-shard.ts 1/16 > shard.txt
//   npm run test:e2e -- --test-list=shard.txt
//
// Playwright の `--shard` は、ファイル名の順に並べたテストを件数で切る。重いテストは同じファイルや
// 隣のファイルに固まっているので、1 台に集まり、毎回その台だけを待つことになる。ここでは同じ並びを
// 1 件ずつ順番に配り、隣り合うテストを別々の台へ分ける。所要時間の表は持たないので、テストが
// 増減しても直すものは無い (#836)。
//
// 一覧の書き方を取り違えると、テストが黙って抜けたまま緑になる。書いた一覧を Playwright に読ませ直し、
// 担当のテストとちょうど一致しなければ 1 で終わる。

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** 一覧の区切り。Playwright は行にこれがあれば、これだけを区切りに使う。 */
const DELIMITER = " › ";

interface Spec {
  readonly title: string;
  readonly file: string;
  readonly tests: readonly { readonly projectName: string }[];
}
interface Suite {
  readonly title: string;
  readonly suites?: readonly Suite[];
  readonly specs?: readonly Spec[];
}
interface Report {
  readonly config: { readonly rootDir: string };
  readonly suites: readonly Suite[];
}
interface Entry {
  readonly key: string;
  readonly file: string;
}

/**
 * `playwright test --list --reporter=json` の結果から、テストを Playwright の並びのまま取り出す。
 */
export function listTests(report: Report): Entry[] {
  const entries: Entry[] = [];
  const walk = (suite: Suite, titles: readonly string[]): void => {
    for (const spec of suite.specs ?? []) {
      const path = [...titles, spec.title];
      const odd = path.find(
        (title) => /[›\n]/.test(title) || title !== title.trim() || title === ""
      );
      if (odd !== undefined) {
        throw new Error(
          `一覧に書けない題です (「›」・改行・前後の空白・空): ${JSON.stringify(odd)} (${spec.file})`
        );
      }
      for (const { projectName } of spec.tests) {
        entries.push({
          key: [`[${projectName}]`, spec.file, ...path].join(DELIMITER),
          file: spec.file,
        });
      }
    }
    for (const child of suite.suites ?? [])
      walk(child, [...titles, child.title]);
  };
  for (const file of report.suites) walk(file, []);
  return entries;
}

/** `current` 台目 (1 始まり) の担当。 */
export function pickShard<T>(
  entries: readonly T[],
  current: number,
  total: number
): T[] {
  return entries.filter((_, index) => index % total === current - 1);
}

export function parseShard(text: string | undefined): {
  current: number;
  total: number;
} {
  const [, current, total] = /^(\d+)\/(\d+)$/.exec(text ?? "") ?? [];
  const shard = { current: Number(current), total: Number(total) };
  if (!(shard.current >= 1 && shard.current <= shard.total)) {
    throw new Error("usage: node scripts/e2e-shard.ts <台>/<全台数>");
  }
  return shard;
}

function playwrightList(args: readonly string[]): Report {
  const { status, stdout, stderr } = spawnSync(
    "npx",
    ["playwright", "test", "--list", "--reporter=json", ...args],
    { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }
  );
  if (status !== 0) {
    throw new Error(
      `テストの一覧を取れません\n${stderr}\n${stdout.slice(-2000)}`
    );
  }
  return JSON.parse(stdout) as Report;
}

function main(): void {
  const { current, total } = parseShard(process.argv[2]);
  const report = playwrightList([]);
  const all = listTests(report);

  // 順番に走る前提のテストは、別々の台へ分けると前提が崩れる。
  for (const file of new Set(all.map((entry) => entry.file))) {
    const source = readFileSync(join(report.config.rootDir, file), "utf8");
    if (/mode:\s*["']serial["']|describe\.serial/.test(source)) {
      throw new Error(`serial のテストは台に分けられません: ${file}`);
    }
  }

  const mine = pickShard(all, current, total).map((entry) => entry.key);
  if (mine.length === 0) throw new Error("担当のテストがありません");
  const text = `${mine.join("\n")}\n`;

  const work = mkdtempSync(join(tmpdir(), "e2e-shard-"));
  try {
    const file = join(work, "list.txt");
    writeFileSync(file, text);
    const read = listTests(playwrightList([`--test-list=${file}`]));
    const got = read.map((entry) => entry.key).sort();
    if (JSON.stringify(got) !== JSON.stringify([...mine].sort())) {
      throw new Error(
        `一覧が担当と一致しません (担当 ${mine.length} 件、Playwright の読み取り ${got.length} 件)`
      );
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  process.stdout.write(text);
  console.error(
    `${current}/${total} 台目: ${all.length} 件のうち ${mine.length} 件`
  );
}

if (import.meta.main) main();
