#!/usr/bin/env node
// 持ち主が昇格の前に見ることを、昇格の操作ごとの Issue に並べる (#1576 / ADR 1576)。
// .github/workflows/deployed-versions.yml が、配信が終わるたびに versions.json を渡して呼ぶ。
//
//   ベータに配る前に開発環境で見る: …   ベータへ配ると閉じ、見終わっていない行は下へ移る
//   本番に出す前にベータで見る: …       本番へ昇格すると閉じる
//
// 行とチェックの正本は、開いている Issue の本文。どの版との差かは本文の先頭の印に持ち、いま出ている版と
// 違えば「その操作が済んだ」とみなす。途中で落ちても、次に動いたときに続きから揃う。
//
// 使い方: node scripts/release-checks.mjs <versions.json>
// 依存は node と gh だけにする (npm ci をしない)。

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { promotionLink, promotionTitle } from "./promotion.mjs";
import { ghOk, jsonLines } from "./release.mjs";

export const LABEL = "release-check";
/** PR 本文の節の見出し。.github/pull_request_template.md と揃える (テストが突き合わせる)。 */
export const HEADING = "## 持ち主が見ること";
/** 本番のデータ・ログイン・ライブにかかわり、ベータでしか確かめられない行の頭。 */
export const ON_BETA = "ベータで: ";
/** 段階を `beta` に留めた機能の行の頭。昇格しても本番に出ないので、ベータへ配れば見ることは終わる。 */
export const BETA_ONLY = "ベータだけ: ";
const BETA_ONLY_HEADING = "**ベータだけの機能**";
const LATER_HEADING = "**ベータに出てから見る**";

const TITLES = {
  beta: "ベータに配る前に開発環境で見る",
  production: "本番に出す前にベータで見る",
};

/** 何を昇格するときも、ベータで見ること。版が替わるたびにチェックを外す。 */
export const ALWAYS = [
  "**毎回** ログインすると、元の画面へ戻る",
  "**毎回** 試し用の作品を保存すると、本番でも開け、Gist にも届く",
  "**毎回** 前に共有した作品の URL が開き、作品が動く",
];

/**
 * @typedef {{ text: string, checked: boolean }} Row
 * @typedef {{ number: number, title: string, body: string }} Issue
 * @typedef {{ kind: string, title: string, number: number | null, url: string }} Change
 * @typedef {{ production: string, beta: string, dev: string }} Shas
 * @typedef {{
 *   sha: Shas,
 *   betaRun: number,
 *   deployedAt: Shas,
 *   waiting: { production: Change[], beta: Change[], dev: Change[] },
 * }} Versions
 * @typedef {{ number: number | null, title: string, body: string, changed: boolean }} Target
 */

const CHANGES = "## 出るもの";
/** 種類の名前と並び。管理画面 (apps/web/src/lib/admin/deployments.ts) と揃える (テストが突き合わせる)。 */
export const KINDS = { feature: "新機能", fix: "修正", other: "そのほか" };

const MARK =
  /^<!-- release-check (beta|production) base=([0-9a-f]{40}) (?:read|to)=(\w+) -->/;

/**
 * Issue の本文を読む。印が無ければ null (手で立てた別の Issue)。
 * @param {Issue} issue
 */
export function parseIssue({ number, title, body }) {
  const [, kind, base, last] = MARK.exec(body) ?? [];
  if (!kind) return null;
  /** @type {Row[]} */
  const rows = [];
  /** @type {string[]} */
  const later = [];
  /** @type {Row[]} */
  const betaOnly = [];
  let inBetaOnly = false;
  for (const line of body.split(/\r?\n/)) {
    // ここから下の一覧は、見ることの行ではない。
    if (line.startsWith(CHANGES)) break;
    if (line.startsWith(BETA_ONLY_HEADING)) inBetaOnly = true;
    if (line.startsWith(LATER_HEADING)) inBetaOnly = false;
    const [, mark, text] = /^[-*] (?:\[([ xX])\] )?(.+)$/.exec(line) ?? [];
    if (!text) continue;
    if (mark === undefined) {
      later.push(text.trim());
      continue;
    }
    const tagged = text.startsWith(BETA_ONLY);
    (inBetaOnly || tagged ? betaOnly : rows).push({
      text: (tagged ? text.slice(BETA_ONLY.length) : text).trim(),
      checked: mark !== " ",
    });
  }
  return { number, title, body, kind, base, last, rows, betaOnly, later };
}

/**
 * PR 本文の節から、見ることの行を取り出す。
 * @param {number} number
 * @param {string} body
 */
export function checksIn(number, body) {
  const lines = body
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .split(/\r?\n/)
    .map((line) => line.trimEnd());
  const start = lines.indexOf(HEADING);
  if (start === -1) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^(#{1,2} |---$)/.test(line));
  return rest
    .slice(0, end === -1 ? undefined : end)
    .flatMap((line) => {
      const text = /^[-*] (?:\[[ xX]\] )?(.+)$/.exec(line)?.[1]?.trim();
      return text ? [text] : [];
    })
    .map((text) =>
      text.includes(`#${number}`) ? text : `${text} (#${number})`
    );
}

const area = (/** @type {string} */ text) =>
  /^\*\*(.+?)\*\*/.exec(text)?.[1] ?? "";

/**
 * 同じ文の行を重ねず、同じ種類 (行の頭の太字) の行の後ろへ足す。
 * @param {Row[]} rows
 * @param {Row} row
 */
function add(rows, row) {
  if (rows.some(({ text }) => text === row.text)) return;
  const at = rows.findLastIndex(({ text }) => area(text) === area(row.text));
  rows.splice(at === -1 ? rows.length : at + 1, 0, row);
}

/** タイトルに並べる種類の数。一覧で切れない長さにする。 */
const AREAS_IN_TITLE = 4;

/**
 * 一覧で中身が分かり、閉じた後もどの回か見分けられるよう、行の種類を入れる。
 * @param {"beta" | "production"} kind
 * @param {Row[]} rows
 */
function titleOf(kind, rows) {
  const areas = [
    ...new Set(
      rows.flatMap(({ text }) =>
        ALWAYS.includes(text) ? [] : area(text) || []
      )
    ),
  ];
  if (areas.length === 0) return TITLES[kind];
  const more = areas.length > AREAS_IN_TITLE ? " ほか" : "";
  return `${TITLES[kind]}: ${areas.slice(0, AREAS_IN_TITLE).join("・")}${more}`;
}

const HELP =
  "よければチェック。変なところは、**チェックせずにコメント** (画像か一言)。";
const NOTE =
  "<sub>着手する Issue ではない。行のほかは Actions が書き直す。行の書き方は AGENTS.md</sub>";

/**
 * いまの版と、次に出る版。日時は日本時間。
 * @param {string} repo
 * @param {Versions} versions
 * @param {"beta" | "production"} to
 */
function versionsLine(repo, { sha, deployedAt }, to) {
  const from = to === "beta" ? "dev" : "beta";
  const commit = (/** @type {keyof Shas} */ key) =>
    `[\`${sha[key].slice(0, 7)}\`](https://github.com/${repo}/commit/${sha[key]})`;
  const time = (/** @type {keyof Shas} */ key) =>
    new Date(deployedAt[key]).toLocaleString("ja-JP", {
      timeZone: "Asia/Tokyo",
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  const names = { production: "本番", beta: "ベータ", dev: "開発環境" };
  return `**${names[to]}** ${commit(to)} (${time(to)} から) → ${commit(from)} (${time(from)} に${names[from]}へ出た版)`;
}

/** 並べる変更の数。Issue の本文は 65,536 字までで、超えると書き込みごと失敗する。 */
const MAX_CHANGES = 300;

/**
 * 配る・昇格すると出る変更。種類ごとに畳む。
 * @param {Change[]} changes
 */
function changesOf(changes) {
  const escape = (/** @type {string} */ text) =>
    text.replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`);
  const omitted = Math.max(0, changes.length - MAX_CHANGES);
  const shown = new Set(changes.slice(omitted));
  return [
    `${CHANGES} (${changes.length} 件)`,
    "",
    `[図で見る](https://dev.p5stage.org/admin/deployments)${omitted > 0 ? `。古い ${omitted} 件は、ここでは省いた` : ""}`,
    "",
    ...Object.entries(KINDS).flatMap(([kind, name]) => {
      const found = changes.filter((change) => change.kind === kind);
      if (found.length === 0) return [];
      return [
        `<details><summary>${name} ${found.length} 件</summary>`,
        "",
        ...found
          .filter((change) => shown.has(change))
          .map(
            ({ title, number, url }) =>
              `- ${escape(title)} ([${number === null ? "commit" : `#${number}`}](${url}))`
          ),
        "",
        "</details>",
        "",
      ];
    }),
  ];
}

/**
 * @param {string} repo
 * @param {Versions} versions
 * @param {{ read: number, rows: Row[], betaOnly: Row[], later: string[] }} content
 */
function betaBody(repo, versions, { read, rows, betaOnly, later }) {
  const { sha, waiting } = versions;
  return [
    `<!-- release-check beta base=${sha.beta} read=${read} -->`,
    versionsLine(repo, versions, "beta"),
    ...(waiting.production.length === 0
      ? [
          "",
          "本番はベータと同じ版。本番に出すものは、ベータに配ると別の Issue に並ぶ。",
        ]
      : []),
    "",
    "## 見ること",
    "",
    `[開発環境](https://dev.p5stage.org/ja/) で見て、${HELP}`,
    "",
    ...list(rows),
    ...(betaOnly.length === 0
      ? []
      : [
          "",
          `${BETA_ONLY_HEADING} (昇格しても本番には出ない)`,
          "",
          ...list(betaOnly),
        ]),
    ...(later.length === 0
      ? []
      : [
          "",
          `${LATER_HEADING} (今は見なくてよい)`,
          "",
          ...later.map((text) => `- ${text}`),
        ]),
    "",
    ...changesOf(waiting.beta),
    "## 配る",
    "",
    `**[ベータに配る](https://github.com/${repo}/actions/workflows/deploy-beta.yml)** (Run workflow → 承認)。配るとこの Issue は閉じ、残した行は次の Issue へ移る (ベータだけの機能の行は移さない)。`,
    "",
    "Run workflow の SHA の欄に次を貼ると、Actions の一覧に配った版が出る。空でも配れる。",
    "",
    "```",
    sha.dev,
    "```",
    "",
    NOTE,
  ].join("\n");
}

/**
 * @param {string} repo
 * @param {Versions} versions
 * @param {Row[]} rows
 */
function productionBody(repo, versions, rows) {
  const { sha, betaRun, waiting } = versions;
  return [
    `<!-- release-check production base=${sha.production} to=${sha.beta} -->`,
    versionsLine(repo, versions, "production"),
    "",
    "## 見ること",
    "",
    `[ベータ](https://beta.p5stage.org/ja/) で見て、${HELP}`,
    "本番と同じ作品を書き換えるので、**試し用の作品**を使う。",
    "",
    ...list(rows),
    "",
    ...changesOf(waiting.production),
    `[ベータだけの機能](https://github.com/${repo}/blob/main/apps/web/src/lib/release/stages.ts)の変更も含む。昇格しても本番の画面には出ない。`,
    "",
    "## 昇格する",
    "",
    `**[昇格 PR を作る](${promotionLink(repo, sha.beta, betaRun)})**。\`checked\` に見たことを一言書き、次の題と \`no-issue\` ラベルを付けて、自分でマージする。本番に出るとこの Issue は閉じる。`,
    "",
    "```",
    promotionTitle(sha.beta),
    "```",
    "",
    NOTE,
  ].join("\n");
}

const list = (/** @type {Row[]} */ rows) =>
  rows.length === 0
    ? ["見ることは無い。"]
    : rows.map(({ text, checked }) => `- [${checked ? "x" : " "}] ${text}`);

const toBeta = (/** @type {string} */ text) =>
  text.replaceAll("https://dev.p5stage.org", "https://beta.p5stage.org");

/**
 * 開いている Issue と、いま出ている版から、あるべき Issue を決める。
 *
 * @param {string} repo
 * @param {Versions} versions
 * @param {Issue[]} issues ラベルの付いた、開いている Issue
 * @param {(number: number) => string} bodyOf PR の本文を読む
 * @returns {{ production: Target | null, beta: Target | null, closing: { number: number, kind: string }[] }}
 */
export function plan(repo, versions, issues, bodyOf) {
  const { sha, waiting } = versions;
  const numbers = (/** @type {Change[]} */ changes) =>
    changes.flatMap(({ number }) => (number === null ? [] : [number]));
  /** 行に書かれた PR のどれかが、まだその中にあるか。 */
  const within = (/** @type {Change[][]} */ ...lists) => {
    const set = new Set(numbers(lists.flat()));
    return (/** @type {string} */ text) =>
      [...text.matchAll(/#(\d+)/g)].some(([, n]) => set.has(Number(n)));
  };
  const beforeBeta = within(waiting.beta, waiting.dev);
  const beforeProduction = within(
    waiting.production,
    waiting.beta,
    waiting.dev
  );

  const open = issues.flatMap((issue) => parseIssue(issue) ?? []);
  const pick = (/** @type {"beta" | "production"} */ kind) => {
    const all = open.filter((issue) => issue.kind === kind);
    const current = all.find((issue) => issue.base === sha[kind]);
    return { current, stale: all.filter((issue) => issue !== current) };
  };
  const beta = pick("beta");
  const production = pick("production");

  const betaRows = [...(beta.current?.rows ?? [])];
  const betaOnly = [...(beta.current?.betaOnly ?? [])];
  const later = [...(beta.current?.later ?? [])];
  const keep = (/** @type {string} */ text) =>
    void (later.includes(text) || later.push(text));

  const sameVersion = production.current?.last === sha.beta;
  /** @type {Row[]} */
  const productionRows = ALWAYS.map((text) => ({
    text,
    checked:
      sameVersion &&
      !!production.current?.rows.some((r) => r.text === text && r.checked),
  }));
  for (const row of production.current?.rows ?? []) add(productionRows, row);

  for (const { rows } of production.stale)
    for (const row of rows)
      if (beforeProduction(row.text)) add(productionRows, row);
  for (const issue of beta.stale) {
    for (const row of issue.rows) {
      if (beforeBeta(row.text)) add(betaRows, row);
      // チェックの付いた行は、閉じる Issue に残す。
      else if (!row.checked)
        add(productionRows, { text: toBeta(row.text), checked: false });
    }
    for (const row of issue.betaOnly)
      if (beforeBeta(row.text)) add(betaOnly, row);
    for (const text of issue.later) {
      if (beforeBeta(text)) keep(text);
      else add(productionRows, { text: toBeta(text), checked: false });
    }
  }

  // 前に読んだ PR より後に Dev へ出たものだけを読む。人が消した行を、もう一度足さないため。
  const onDev = numbers(waiting.beta);
  const read = Number((beta.current ?? beta.stale[0])?.last ?? 0);
  for (const number of onDev.slice(onDev.indexOf(read) + 1)) {
    for (const text of checksIn(number, bodyOf(number))) {
      if (text.startsWith(ON_BETA)) keep(text.slice(ON_BETA.length));
      else if (text.startsWith(BETA_ONLY))
        add(betaOnly, { text: text.slice(BETA_ONLY.length), checked: false });
      else add(betaRows, { text, checked: false });
    }
  }

  const target = (
    /** @type {"beta" | "production"} */ kind,
    /** @type {Issue | undefined} */ current,
    /** @type {Row[]} */ rows,
    /** @type {string} */ body
  ) => {
    const title = titleOf(kind, rows);
    return {
      number: current?.number ?? null,
      title,
      body,
      changed:
        current?.title !== title ||
        current.body.replaceAll("\r\n", "\n").trim() !== body,
    };
  };
  return {
    production:
      waiting.production.length === 0
        ? null
        : target(
            "production",
            production.current,
            productionRows,
            productionBody(repo, versions, productionRows)
          ),
    beta:
      waiting.beta.length === 0 &&
      betaRows.length + betaOnly.length + later.length === 0
        ? null
        : target(
            "beta",
            beta.current,
            [...betaRows, ...betaOnly],
            betaBody(repo, versions, {
              read: onDev.at(-1) ?? read,
              rows: betaRows,
              betaOnly,
              later,
            })
          ),
    closing: [...beta.stale, ...production.stale].map(({ number, kind }) => ({
      number,
      kind,
    })),
  };
}

function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  const [file] = process.argv.slice(2);
  if (!repo || !file)
    throw new Error("GITHUB_REPOSITORY と versions.json のパスが要ります");
  /** @type {Versions} */
  const versions = JSON.parse(readFileSync(file, "utf8"));

  const send = (
    /** @type {string} */ method,
    /** @type {string} */ path,
    /** @type {object} */ fields
  ) => {
    const r = spawnSync(
      "gh",
      ["api", "-X", method, `repos/${repo}/${path}`, "--input", "-"],
      { encoding: "utf8", input: JSON.stringify(fields) }
    );
    if (r.status !== 0)
      throw new Error(`gh api ${method} ${path}: ${r.stderr}`);
    return JSON.parse(r.stdout);
  };
  /** @type {Map<number, string>} */
  const bodies = new Map();
  const bodyOf = (/** @type {number} */ number) => {
    const known = bodies.get(number);
    if (known !== undefined) return known;
    const { body } = JSON.parse(ghOk(["api", `repos/${repo}/pulls/${number}`]));
    bodies.set(number, body ?? "");
    return body ?? "";
  };
  const decide = () =>
    plan(
      repo,
      versions,
      jsonLines(
        ghOk([
          "api",
          `repos/${repo}/issues?labels=${LABEL}&state=open&per_page=100`,
          "--jq",
          '.[] | select(.pull_request == null) | {number, title, body: (.body // "")}',
        ])
      ),
      bodyOf
    );
  // 1 度目で PR の本文を読み終え、書く直前に Issue を読み直す。間に付いたチェックを消さないため。
  decide();
  const { production, beta, closing } = decide();

  const save = (/** @type {Target | null} */ target) => {
    if (target === null) return null;
    const { number, title, body, changed } = target;
    if (number === null) {
      const made = send("POST", "issues", { title, body, labels: [LABEL] });
      console.log(`#${made.number} を開いた: ${title}`);
      return made.number;
    }
    if (changed) {
      send("PATCH", `issues/${number}`, { title, body });
      console.log(`#${number} を書き直した: ${title}`);
    }
    return number;
  };
  // 行を受け取る側を先に書く。閉じるのは最後なので、途中で落ちても行は消えない。
  const productionNumber = save(production);
  save(beta);
  for (const { number, kind } of closing) {
    const body =
      kind === "beta"
        ? `ベータに出た。${productionNumber === null ? "" : `続きは #${productionNumber}。`}`
        : "本番に出た。[本番](https://p5stage.org/ja/) で、ログイン・保存・作品ページが動くかを見る。変なら、ここにコメント。";
    send("POST", `issues/${number}/comments`, { body });
    send("PATCH", `issues/${number}`, { state: "closed" });
    console.log(`#${number} を閉じた`);
  }
}

// テストが関数だけを読み込めるよう、直に走らせたときだけ動く。
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
