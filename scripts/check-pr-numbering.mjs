#!/usr/bin/env node
// 開いている PR が足す ADR・D1 マイグレーションの番号が、いまの main と重なっていないかを
// 検査し、重なった PR の auto-merge を外してコメントする (#378 / ADR 0061)。
//
// なぜ要るか: PR の CI はその時点の main と合わせた形で走るので、並行する 2 本の PR が
// 同じ「次の番号」を取ると、どちらの CI も通り、auto-merge で両方 main に入る
// (`check-numbering.mjs` の冒頭を参照)。番号の重なりは git の衝突にならないので、
// GitHub も PR を止めない。main に番号付きのファイルが入った時点で開いている PR を
// 突き合わせ、後から入りそうな方の auto-merge を外して止める。
//
// 止めるのは重なった PR だけ。番号に関係しない PR には何もしない。重なりを見つけても
// 終了コードは 0 (検知と処置が役目で、main のワークフローを赤くする理由ではない)。
// API の失敗は非 0 で落とす。
//
// 使い方 (numbering-guard ワークフローから、main のチェックアウトの上で):
//   GH_TOKEN=... node scripts/check-pr-numbering.mjs <owner/repo> [--dry-run]
// --dry-run は判定だけ出して、auto-merge を外さずコメントもしない。

import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";

import { findDuplicates, NUMBERED, TARGETS } from "./check-numbering.mjs";

/** コメントのマーカー。head SHA ごとに 1 度だけ書く (main が進むたびに同じ指摘を重ねない)。 */
export const MARKER_PREFIX = "<!-- numbering-guard:";

/** PR の変更で、そのパスが足される状態 (renamed / copied は新しい名前が足される)。 */
const ADDING = new Set(["added", "renamed", "copied"]);

/**
 * @typedef {{ filename: string, status: string, previous_filename?: string }} PrFile
 *   PR files API (`GET /repos/{owner}/{repo}/pulls/{n}/files`) の 1 件
 * @typedef {{ dir: string, number: string, fromPr: string[], fromMain: string[] }} Conflict
 *   重なった番号と、PR が足したファイル名・main にあるファイル名
 */

/**
 * PR をいまの main に重ねたとき、PR が足したファイルを含む番号の重なりを返す。
 * main 側だけで既に重なっている番号は、その PR の責任ではないので返さない。
 * @param {Record<string, string[]>} mainNames TARGETS ごとの、main にあるファイル名
 * @param {PrFile[]} prFiles PR の変更ファイル
 * @returns {Conflict[]}
 */
export function findConflicts(mainNames, prFiles) {
  /** @type {Conflict[]} */
  const conflicts = [];
  for (const dir of TARGETS) {
    const added = new Set();
    const removed = new Set();
    for (const f of prFiles) {
      if (posix.dirname(f.filename) === dir && ADDING.has(f.status)) {
        added.add(posix.basename(f.filename));
      }
      if (posix.dirname(f.filename) === dir && f.status === "removed") {
        removed.add(posix.basename(f.filename));
      }
      if (
        f.status === "renamed" &&
        f.previous_filename &&
        posix.dirname(f.previous_filename) === dir
      ) {
        removed.add(posix.basename(f.previous_filename));
      }
    }
    const numberedAdds = [...added].filter((n) => NUMBERED.test(n));
    if (numberedAdds.length === 0) continue;

    const main = (mainNames[dir] ?? []).filter((n) => !removed.has(n));
    const merged = [...new Set([...main, ...added])].sort();
    for (const [number, files] of findDuplicates(merged)) {
      const fromPr = files.filter((n) => added.has(n));
      if (fromPr.length === 0) continue;
      conflicts.push({
        dir,
        number,
        fromPr,
        fromMain: files.filter((n) => !added.has(n)),
      });
    }
  }
  return conflicts;
}

/**
 * PR に書くコメントの本文。
 * @param {Conflict[]} conflicts
 * @param {string} headSha PR の head SHA (マーカーに入れる)
 * @param {boolean} autoMergeDisabled auto-merge を外したか
 */
export function formatComment(conflicts, headSha, autoMergeDisabled) {
  const lines = conflicts.map((c) => {
    const files = [
      ...c.fromPr.map((n) => `\`${n}\` (この PR)`),
      ...c.fromMain.map((n) => `\`${n}\` (main)`),
    ].join(" / ");
    return `- \`${c.dir}\` の ${c.number}: ${files}`;
  });
  return [
    `${MARKER_PREFIX}${headSha} -->`,
    "## 番号が main と重なりました",
    "",
    "この PR が足すファイルの番号が、main に先に入ったファイルと重なっています。このままマージすると main の `check:numbering` が落ち、deploy が止まります。",
    ...(autoMergeDisabled ? ["", "**auto-merge を外しました。**"] : []),
    "",
    ...lines,
    "",
    "直し方: main を取り込み、空いている番号へファイル名を変えて、本文や他のファイルからの参照 (「ADR NNNN」など) も合わせて直します。push して CI が通ったら auto-merge を掛け直してください (#378 / ADR 0061)。",
  ].join("\n");
}

/** gh を呼んで標準出力を返す。 */
function gh(args) {
  return execFileSync("gh", args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

/** main のチェックアウトから、TARGETS ごとのファイル名を読む。 */
function readMainNames(root) {
  /** @type {Record<string, string[]>} */
  const names = {};
  for (const dir of TARGETS) {
    names[dir] = readdirSync(join(root, dir), { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => e.name);
  }
  return names;
}

/** `gh api --paginate` が配列ごとに出す JSON (`[...][...]`) を 1 つの配列にする。 */
function parsePaginated(out) {
  return JSON.parse(`[${out.trim().replace(/\]\s*\[/g, "],[")}]`).flat();
}

function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const repo = args.find((a) => !a.startsWith("--"));
  if (!repo) {
    console.error(
      "使い方: node scripts/check-pr-numbering.mjs <owner/repo> [--dry-run]"
    );
    process.exit(2);
  }
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const mainNames = readMainNames(root);

  /** @type {{ number: number, headRefOid: string, autoMergeRequest: unknown }[]} */
  const prs = JSON.parse(
    gh([
      "pr",
      "list",
      "--repo",
      repo,
      "--state",
      "open",
      "--limit",
      "200",
      "--json",
      "number,headRefOid,autoMergeRequest",
    ])
  );
  console.log(`開いている PR: ${prs.length} 本`);

  let found = 0;
  for (const pr of prs) {
    /** @type {PrFile[]} */
    const files = parsePaginated(
      gh(["api", "--paginate", `repos/${repo}/pulls/${pr.number}/files`])
    );
    const conflicts = findConflicts(mainNames, files);
    if (conflicts.length === 0) {
      console.log(`OK: #${pr.number}`);
      continue;
    }
    found++;
    for (const c of conflicts) {
      console.log(
        `NG: #${pr.number} ${c.dir} の ${c.number}: PR ${c.fromPr.join(", ")} / main ${c.fromMain.join(", ")}`
      );
    }
    if (dryRun) continue;

    const autoMerge = pr.autoMergeRequest != null;
    if (autoMerge) {
      gh(["pr", "merge", String(pr.number), "--repo", repo, "--disable-auto"]);
      console.log(`  #${pr.number} の auto-merge を外した`);
    }
    const marker = `${MARKER_PREFIX}${pr.headRefOid} -->`;
    const bodies = gh([
      "api",
      "--paginate",
      `repos/${repo}/issues/${pr.number}/comments`,
      "--jq",
      ".[].body",
    ]);
    if (bodies.includes(marker)) {
      console.log(`  #${pr.number} には同じ head への指摘が既にある`);
      continue;
    }
    gh([
      "pr",
      "comment",
      String(pr.number),
      "--repo",
      repo,
      "--body",
      formatComment(conflicts, pr.headRefOid, autoMerge),
    ]);
    console.log(`  #${pr.number} にコメントした`);
  }
  console.log(`番号が重なった PR: ${found} 本${dryRun ? " (dry-run)" : ""}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
