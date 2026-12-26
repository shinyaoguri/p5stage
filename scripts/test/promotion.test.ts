/**
 * 本番への昇格 (#1250 / ADR 1250)。見るのは、**運営者が Beta で確かめた SHA のほかは本番に出ない**こと。
 */
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

// @ts-expect-error -- JS のスクリプト (型定義を持たない)。
import * as promotion from "../promotion.mjs";
// @ts-expect-error -- JS のスクリプト (型定義を持たない)。
import { deployJobName, WEB_DEPLOY_STEP } from "../release.mjs";

type Promotion = { sha: string; betaRun: number; checked: string };
type Input = {
  pr: { base: string; autoMerge: boolean; mergedBy: string | null };
  merged: boolean;
  promotion: Promotion;
  onBeta: { sha: string; run: number } | null;
  freeze?: string;
  source: {
    deployed: () => string | null;
    history: (until: string | null) => string[] | null;
    passed: (sha: string) => boolean;
  };
};
const {
  approve,
  onlyPromotion,
  parsePromotion,
  promotionFile,
  promotionLink,
  promotionTitle,
} = promotion as {
  approve: (input: Input) => string;
  onlyPromotion: (files: string[]) => boolean;
  parsePromotion: (filename: string, text: string) => Promotion;
  promotionFile: (
    files: { filename: string; status: string }[]
  ) => string | null;
  promotionLink: (repo: string, sha: string, run: number) => string;
  promotionTitle: (sha: string) => string;
};

const [A, B, C] = ["a", "b", "c"].map((c) => c.repeat(40)) as [
  string,
  string,
  string,
];
const path = (sha: string) => `.github/promotions/${sha}.json`;
const record = { sha: B, betaRun: 22, checked: "保存と再表示" };

describe("昇格してよいか", () => {
  // main は新しい順に C B A。本番は A、Beta は B、Dev は C。
  const main = [C, B, A];
  const run = (over: Partial<Input> = {}) =>
    approve({
      pr: { base: "main", autoMerge: false, mergedBy: "shinyaoguri" },
      merged: true,
      promotion: record,
      onBeta: { sha: B, run: 22 },
      freeze: "",
      source: {
        deployed: () => A,
        history: (until) =>
          until === null ? main : main.slice(0, main.indexOf(until) + 1),
        passed: () => true,
      },
      ...over,
    });
  const source = (over: Partial<Input["source"]>) => ({
    deployed: () => A,
    history: () => main,
    passed: () => true,
    ...over,
  });

  it("Beta に出ている B だけを出す。先に進んだ main の C は出さない", () => {
    expect(run()).toBe(B);
    expect(() => run({ promotion: { ...record, sha: C } })).toThrow("Beta");
  });

  it("運営者以外のマージ・自動マージ・別の枝への PR を断る", () => {
    const pr = { base: "main", autoMerge: false, mergedBy: "shinyaoguri" };
    for (const change of [
      { mergedBy: "other" },
      { mergedBy: null },
      { autoMerge: true },
      { base: "other" },
    ])
      expect(() => run({ pr: { ...pr, ...change } })).toThrow();
  });

  it("Beta が別の版に進んだ・記録の run が違う・Beta に出ていない版を断る", () => {
    expect(() => run({ onBeta: { sha: C, run: 23 } })).toThrow("Beta");
    expect(() => run({ onBeta: { sha: B, run: 23 } })).toThrow("Beta");
    expect(() => run({ onBeta: null })).toThrow("Beta");
  });

  it("検査に落ちた版と、本番より古い版を断る", () => {
    expect(() => run({ source: source({ passed: () => false }) })).toThrow(
      "ci-gate"
    );
    expect(() =>
      run({ source: source({ deployed: () => C, history: () => [C] }) })
    ).toThrow("新しい");
  });

  it("途中で落ちた反映の出し直しは通す", () => {
    expect(
      run({ source: source({ deployed: () => B, history: () => [B] }) })
    ).toBe(B);
  });

  it("凍結中は反映しない。マージの前の検査は止めない", () => {
    expect(() => run({ freeze: "授業" })).toThrow("凍結");
    const pr = { base: "main", autoMerge: false, mergedBy: null };
    expect(run({ freeze: "授業", merged: false, pr })).toBe(B);
  });
});

describe("昇格のファイル", () => {
  it("昇格に触れない PR は素通しし、ほかの変更の混ざった PR と書き換えを断る", () => {
    const file = { filename: path(B), status: "added" };
    expect(promotionFile([{ filename: "a.ts", status: "added" }])).toBeNull();
    expect(promotionFile([file])).toBe(path(B));
    for (const files of [
      [file, { filename: "a.ts", status: "modified" }],
      [{ filename: "a.ts", status: "modified" }, file],
      [file, { filename: path(C), status: "added" }],
      [{ ...file, status: "modified" }],
      [{ ...file, status: "removed" }],
    ])
      expect(() => promotionFile(files)).toThrow();
  });

  it("名前と中身の SHA が一致し、確かめたことが書いてあるものだけを読む", () => {
    expect(parsePromotion(path(B), JSON.stringify(record))).toEqual(record);
    for (const change of [
      { sha: C },
      { sha: "b" },
      { betaRun: "22" },
      { betaRun: 0 },
      { checked: " " },
      { checked: undefined },
      { extra: 1 },
    ])
      expect(
        () => parsePromotion(path(B), JSON.stringify({ ...record, ...change })),
        JSON.stringify(change)
      ).toThrow();
    for (const text of ["", "null", "[]", "{"])
      expect(() => parsePromotion(path(B), text), text).toThrow();
  });

  it("Beta の run が出す入口は、確かめたことを書くまで通らない形で埋める", () => {
    const query = new URL(promotionLink("o/r", B, 22)).searchParams;
    expect(query.get("filename")).toBe(path(B));
    const text = query.get("value")!;
    expect(() => parsePromotion(path(B), text)).toThrow("checked");
    expect(
      parsePromotion(path(B), text.replace('""', '"保存と再表示"'))
    ).toEqual(record);
  });

  it("Beta の run が出すタイトルは、PR のタイトルの検査を通る", () => {
    const { status } = spawnSync("bash", ["scripts/check-pr-title.sh"], {
      env: { ...process.env, PR_TITLE: promotionTitle(B) },
    });
    expect(status).toBe(0);
  });

  it("昇格のファイルだけのコミットを見分ける", () => {
    expect(onlyPromotion([path(B)])).toBe(true);
    expect(onlyPromotion([path(B), "a.ts"])).toBe(false);
    expect(onlyPromotion([])).toBe(false);
  });
});

describe("ワークフローの形", () => {
  const read = (name: string) =>
    readFileSync(`.github/workflows/${name}`, "utf8");
  const promote = parse(read("promote-production.yml"));
  const deploy = parse(read("deploy.yml"));
  const beta = parse(read("deploy-beta.yml"));
  type Step = {
    name?: string;
    run?: string;
    uses?: string;
    "working-directory"?: string;
    with?: Record<string, string>;
    env?: Record<string, string>;
  };
  const steps: Step[] = deploy.jobs.deploy.steps;

  it("本番への反映を呼ぶのは、昇格のファイルが main に入ったときだけ", () => {
    const callers = readdirSync(".github/workflows").filter((name) =>
      read(name).includes("uses: ./.github/workflows/deploy.yml")
    );
    expect(callers).toEqual(["promote-production.yml"]);
    expect(Object.keys(deploy.on)).toEqual(["workflow_call"]);
    expect(promote.on).toEqual({
      push: { branches: ["main"], paths: [".github/promotions/**"] },
    });
  });

  it("本番の配信用の手順を、ほかのワークフローに書かない", () => {
    for (const name of readdirSync(".github/workflows")) {
      if (name === "deploy.yml") continue;
      // コメントを除き、wrangler deploy を直接呼ぶのは --dry-run だけ。
      const body = read(name).replace(/^\s*#.*$/gm, "");
      for (const [line] of body.matchAll(/run:.*wrangler deploy.*/g))
        expect(line, name).toContain("--dry-run");
      expect(body, name).not.toContain("deploy-web.sh");
    }
  });

  it("反映するのは昇格のファイルの SHA で、判定が落ちたら進まない", () => {
    expect(promote.jobs.deploy).toMatchObject({
      needs: "plan",
      with: { sha: "${{ needs.plan.outputs.sha }}" },
    });
    expect(promote.jobs.deploy.if).toBeUndefined();
    expect(JSON.stringify([promote, deploy])).not.toMatch(
      /github\.sha|always\(\)|continue-on-error/
    );
    const candidate = steps.find((s) => s.with?.path === "candidate");
    expect(candidate?.with?.ref).toBe("${{ inputs.sha }}");
    expect(steps.map((s) => s.run)).toContain(
      'GITHUB_SHA="$DEPLOY_SHA" npm run build'
    );
  });

  it("確かめ直しは main の判定で行い、preview → stats → web のすべての前にある", () => {
    const names = steps.map((s) => s.name);
    const order = [
      "反映してよいか確かめ直す",
      "preview (別オリジン実行環境) をデプロイ",
      "stats (研究用統計の受け口) をデプロイ",
      WEB_DEPLOY_STEP,
    ].map((name) => names.indexOf(name));
    expect(order[0]).toBe(1);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(steps[0]!.with?.ref).toBeUndefined();
    expect(steps[1]).toMatchObject({
      run: "node scripts/promotion.mjs confirm",
      env: { DEPLOY_FREEZE: "${{ vars.DEPLOY_FREEZE }}" },
    });
    // 確かめた後に動かすコマンドは、すべて対象の版のもの。
    for (const step of steps.slice(2).filter((s) => s.run))
      expect(step["working-directory"], step.run).toMatch(/^candidate/);
    expect(deploy.jobs.deploy.name).toBe(deployJobName("${{ inputs.sha }}"));
  });

  it("本番の資格情報は Environment production のものを使う", () => {
    expect(deploy.jobs.deploy.environment).toBe("production");
    for (const name of readdirSync(".github/workflows")) {
      if (["deploy.yml", "promote-production.yml"].includes(name)) continue;
      expect(read(name), name).not.toContain("secrets.CLOUDFLARE_API_TOKEN");
    }
  });

  it("本番の D1 に触れる反映は、Beta と合わせて同時に 1 つ", () => {
    const queue = { group: "deploy-production", "cancel-in-progress": false };
    expect(deploy.jobs.deploy.concurrency).toEqual(queue);
    expect(beta.concurrency).toEqual(queue);
  });

  it("書き込みの権限を持たず、CI の ci-gate でもマージの前に確かめる", () => {
    for (const name of ["deploy.yml", "promote-production.yml"]) {
      expect(read(name)).not.toMatch(/: write\b|secrets: inherit/);
      expect(read(name)).not.toMatch(/run:.*\$\{\{/);
    }
    const gate = parse(read("ci.yml")).jobs["ci-gate"];
    expect(gate.steps.map((s: Step) => s.run)).toContain(
      'node scripts/promotion.mjs pr "$PR_NUMBER"'
    );
    expect(gate.permissions).toEqual({
      contents: "read",
      "pull-requests": "read",
      actions: "read",
    });
  });
});
