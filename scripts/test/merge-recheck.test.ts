/**
 * merge-recheck (#611 / ADR 0094) の判定と、検査の一覧の漂流。
 *
 * gh は呼ばない。`gh pr list --json` と jobs API の形を直接渡す。
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// @ts-expect-error -- JS のスクリプト (型定義を持たない)。
import * as recheck from "../merge-recheck.mjs";

const {
  selectTargets,
  judgeJobs,
  formatComment,
  parseLines,
  MARKER_PREFIX,
  RECHECK_STEP,
} = recheck;

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

const pr = (number: number, over: Record<string, unknown> = {}) => ({
  number,
  headRefOid: SHA_A,
  baseRefName: "main",
  isDraft: false,
  isCrossRepository: false,
  ...over,
});

describe("selectTargets", () => {
  it("main 向けで draft でなく同じリポジトリの PR を、番号順に選ぶ", () => {
    expect(
      selectTargets([
        pr(12, { headRefOid: SHA_B }),
        pr(10),
        pr(11, { isDraft: true }),
        pr(13, { isCrossRepository: true }),
        pr(14, { baseRefName: "feat/stacked" }),
      ])
    ).toEqual([
      { pr: 10, sha: SHA_A },
      { pr: 12, sha: SHA_B },
    ]);
  });

  it("開いている PR が無ければ空", () => {
    expect(selectTargets([])).toEqual([]);
  });
});

const job = (
  name: string,
  conclusion: string | null,
  steps: { name: string; conclusion: string | null }[] = []
) => ({ name, conclusion, html_url: `https://example.test/${name}`, steps });

describe("judgeJobs", () => {
  const name = (n: number, sha = SHA_A) => `recheck (#${n} @ ${sha})`;

  it("検査のステップが落ちたときだけ PR のせいにする", () => {
    const got = judgeJobs([
      job(name(3), "failure", [
        { name: "Run actions/checkout@v7", conclusion: "success" },
        { name: RECHECK_STEP, conclusion: "failure" },
      ]),
    ]);
    expect(got).toEqual([
      {
        pr: 3,
        sha: SHA_A,
        verdict: "blame",
        url: `https://example.test/${name(3)}`,
      },
    ]);
  });

  it("検査の手前で落ちたら判定できない (error) とし、PR のせいにしない", () => {
    const got = judgeJobs([
      job(name(4), "failure", [
        { name: "PR の head を取る", conclusion: "failure" },
        { name: RECHECK_STEP, conclusion: "skipped" },
      ]),
      job(name(5), "failure"),
    ]);
    expect(got.map((j: { verdict: string }) => j.verdict)).toEqual([
      "error",
      "error",
    ]);
  });

  it("通った・skip・取り消し・判定前を分ける", () => {
    const got = judgeJobs([
      job(name(9), "success"),
      job(name(7), "cancelled"),
      job(name(8), "skipped"),
      job(name(6), null),
    ]);
    expect(
      got.map((j: { pr: number; verdict: string }) => [j.pr, j.verdict])
    ).toEqual([
      [6, "error"],
      [7, "cancelled"],
      [8, "pass"],
      [9, "pass"],
    ]);
  });

  it("recheck でないジョブと、形の崩れた名前は無視する", () => {
    expect(
      judgeJobs([
        job("targets", "failure"),
        job("act", "failure"),
        job("recheck (#3 @ abc)", "failure", [
          { name: RECHECK_STEP, conclusion: "failure" },
        ]),
      ])
    ).toEqual([]);
  });
});

describe("formatComment", () => {
  const base = {
    headSha: SHA_A,
    mainSha: SHA_B,
    jobUrl: "https://example.test/job",
  };

  it("head SHA のマーカーで始まり、main の SHA とジョブを示す", () => {
    const body = formatComment({ ...base, autoMergeDisabled: true });
    expect(body.startsWith(`${MARKER_PREFIX}${SHA_A} -->`)).toBe(true);
    expect(body).toContain("`bbbbbbb`");
    expect(body).toContain("https://example.test/job");
    expect(body).toContain("auto-merge を外しました");
  });

  it("auto-merge を外していなければそう書かない", () => {
    expect(formatComment({ ...base, autoMergeDisabled: false })).not.toContain(
      "auto-merge を外しました"
    );
  });
});

describe("parseLines", () => {
  it("1 行 1 件の JSON を配列にし、空行を飛ばす", () => {
    expect(parseLines('{"a":1}\n\n{"a":2}\n')).toEqual([{ a: 1 }, { a: 2 }]);
  });
});

describe("ワークフローとスクリプトの整合", () => {
  const workflow = read("../../.github/workflows/merge-recheck.yml");

  it("検査のステップ名とジョブ名の形が judgeJobs と揃っている", () => {
    expect(workflow).toContain(`- name: ${RECHECK_STEP}`);
    expect(workflow).toContain(
      "name: recheck (#${{ matrix.pr }} @ ${{ matrix.sha }})"
    );
  });

  it("verify の決定論的な検査が、すべて recheck-merged.sh の一覧にある", () => {
    // verify ジョブの範囲 (次のジョブのキーまで) にある 1 行の `- run: npm run <名前>` / `npm test`。
    // PR だけのステップ (言い換えの検査は複数行の run) と、e2e ジョブは含まれない。
    const ci = read("../../.github/workflows/ci.yml");
    const verify =
      /\n {2}verify:\n([\s\S]*?)\n {2}[\w-]+:\n/.exec(ci)?.[1] ?? "";
    const inVerify = [
      ...verify.matchAll(/^\s*- run: npm (?:run ([\w:.-]+)|(test))\s*$/gm),
    ].map((m) => m[1] ?? m[2] ?? "");
    expect(inVerify.length).toBeGreaterThan(5);

    const list =
      /^CHECKS=\(([^)]*)\)/m.exec(read("../recheck-merged.sh"))?.[1] ?? "";
    const checks = list.trim().split(/\s+/);
    expect(inVerify.filter((c) => !checks.includes(c))).toEqual([]);
  });
});
