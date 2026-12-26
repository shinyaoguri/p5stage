/** 3 環境の進み具合のデータ (scripts/deployed-versions.mjs)。gh と git は呼ばない。 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { DEPLOY_STEP, DEV_WORKFLOW, deployJobName } from "../deploy-dev.ts";
// @ts-expect-error -- JS のスクリプト (型定義を持たない)。
import { DEV, toChange } from "../deployed-versions.mjs";

const SHA = "a".repeat(40);
const web = ["apps/web/src/pages/index.astro"];
const change = (title: string, files = web) =>
  toChange("o/r", { sha: SHA, title, files });

describe("toChange", () => {
  it("題の頭と番号を外し、PR へつなぐ", () => {
    expect(change("feat(web): 甲 (#1) を足す (#12)")).toEqual({
      kind: "feature",
      title: "甲 (#1) を足す",
      number: 12,
      url: "https://github.com/o/r/pull/12",
    });
  });

  it("PR の無いコミットは、コミットへつなぐ", () => {
    expect(change("題だけ")).toEqual({
      kind: "other",
      title: "題だけ",
      number: null,
      url: `https://github.com/o/r/commit/${SHA}`,
    });
  });

  it("種類を見分け、利用者に届くコードに触れない変更は「そのほか」にする", () => {
    expect(change("feat(web)!: 甲 (#1)").kind).toBe("feature");
    expect(change("fix(web): 甲 (#1)").kind).toBe("fix");
    expect(change("perf(web): 甲 (#1)").kind).toBe("fix");
    expect(change("chore(web): 甲 (#1)").kind).toBe("other");
    expect(change("fix(ops): 甲 (#1)", ["scripts/a.mjs"]).kind).toBe("other");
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
    expect([DEV.workflow, DEV.jobName(SHA), DEV.step]).toEqual([
      DEV_WORKFLOW,
      deployJobName(SHA),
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
