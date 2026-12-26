/** 各環境に出ている版の一覧 (scripts/deployed-versions.mjs)。gh と git は呼ばない。 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { DEPLOY_STEP, DEV_WORKFLOW, deployJobName } from "../deploy-dev.ts";
// @ts-expect-error -- JS のスクリプト (型定義を持たない)。
import { DEV, render } from "../deployed-versions.mjs";

const commit = (letter: string, title: string) => ({
  sha: letter.repeat(40),
  title,
});
const A = commit("a", "feat(web): 甲 (#1)");
const B = commit("b", "fix(web): 乙 | 丙 (#2)");
const C = commit("c", "feat(web): 丁 (#3)");

const body = (waiting: object) =>
  render(
    "o/r",
    {
      production: { commit: A, at: "2026-12-26T15:30:00Z" },
      beta: { commit: B, at: "2026-12-26T06:29:38Z" },
      dev: { commit: C, at: "2026-12-26T05:55:13Z" },
    },
    { production: [], beta: [], dev: [], ...waiting },
    "2026-12-26T16:00:00Z"
  ) as string;

describe("render", () => {
  it("環境ごとの版を、日本時間と一緒に出す", () => {
    const rows = body({}).split("\n").slice(2, 5);
    expect(rows[0]).toMatch(/本番.*`aaaaaaa`.*甲 \(#1\) \| 12\/27 00:30 \|$/);
    // 題の | で表の列がずれない。
    expect(rows[1]).toMatch(/Beta.*`bbbbbbb`.*乙 \\\| 丙 \(#2\) \|/);
    expect(rows[2]).toMatch(/Dev.*`ccccccc`.*丁 \(#3\) \|/);
  });

  it("待っている変更を、待っている環境の下に並べる", () => {
    const [, production, beta, dev] = body({
      production: [B],
      beta: [C],
    }).split("## ");
    expect(production).toMatch(/本番を待つ変更: 1 件[^]*乙/);
    expect(beta).toMatch(/Beta を待つ変更: 1 件[^]*丁/);
    expect(dev).toMatch(/Dev を待つ変更: 0 件\n\nなし/);
  });
});

describe("ほかのファイルとの一致", () => {
  const workflow = (name: string) =>
    parse(
      readFileSync(
        fileURLToPath(
          new URL(`../../.github/workflows/${name}`, import.meta.url)
        ),
        "utf8"
      )
    );

  it("Dev の記録の名前が deploy-dev.ts と同じ", () => {
    expect([DEV.workflow, DEV.jobName(A.sha), DEV.step]).toEqual([
      DEV_WORKFLOW,
      deployJobName(A.sha),
      DEPLOY_STEP,
    ]);
  });

  it("どの環境の配信が終わっても更新する", () => {
    expect(workflow("deployed-versions.yml").on.workflow_run.workflows).toEqual(
      ["deploy-dev.yml", "deploy-beta.yml", "promote-production.yml"].map(
        (file) => workflow(file).name
      )
    );
  });
});
