import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parse } from "yaml";
import {
  chooseCandidate,
  selectCandidate,
  reviewPromotion,
  describePR,
  confirmCandidate,
  type Run,
} from "../promotion";
import { migrate } from "../promotion-build";
// @ts-expect-error 既存のリリース判定は JS
import { deploymentOf } from "../release.mjs";

const A = "a".repeat(40),
  B = "b".repeat(40),
  C = "c".repeat(40);
const owner = "shinyaoguri";
const env = {
  GITHUB_REPOSITORY: "shinyaoguri/p5stage",
  GITHUB_REF: "refs/heads/main",
  GITHUB_ACTOR: owner,
  GITHUB_TRIGGERING_ACTOR: owner,
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_RUN_ATTEMPT: "1",
  GITHUB_SHA: C,
  GITHUB_RUN_ID: "33",
};
const ci: Run = {
  id: 11,
  path: ".github/workflows/ci.yml",
  event: "push",
  head_branch: "main",
  head_sha: B,
  status: "completed",
  conclusion: "success",
  run_attempt: 1,
  actor: { login: "developer" },
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:10:00Z",
};
const beta: Run = {
  ...ci,
  id: 22,
  path: ".github/workflows/promote-beta.yml",
  event: "workflow_dispatch",
  actor: { login: owner },
  created_at: "2026-12-01T01:00:00Z",
  updated_at: "2026-12-01T01:10:00Z",
};
const started = "2026-12-01T02:00:00Z";
const plan = (over: Partial<Run> = {}) =>
  chooseCandidate("production", env, started, ci, { ...beta, ...over });
const pr = () => ({
  mergedBy: owner,
  autoMerge: false,
  base: "main",
  files: [".github/promotion.json"],
  content: JSON.stringify(plan()),
  mergeSha: "d".repeat(40),
});

it("Beta は選んだ B を固定し、main が C に進んでも本番候補は B のまま", () => {
  const chosen = chooseCandidate(
    "beta",
    { ...env, GITHUB_SHA: B, GITHUB_RUN_ID: "22" },
    beta.created_at,
    ci
  );
  expect(chosen).toEqual(plan());
  expect(chosen).toEqual({ mode: "rehearsal", sha: B, ciRun: 11, betaRun: 22 });
  expect(describePR(chosen)).toContain(B);
  expect(describePR(chosen)).toContain("actions/runs/22");
  expect(describePR(chosen)).not.toContain(C);
  expect(reviewPromotion(pr(), plan(), false)).toBe(B);
  expect(() => chooseCandidate("beta", env, started, ci)).toThrow();
  expect(() => chooseCandidate("production", env, started, ci)).toThrow();
});

it("別の利用者・起動元・再実行・凍結を拒否する", () => {
  for (const change of [
    { GITHUB_ACTOR: "other" },
    { GITHUB_TRIGGERING_ACTOR: "other" },
    { GITHUB_REPOSITORY: "fork/p5stage" },
    { GITHUB_REF: "refs/tags/main" },
    { GITHUB_EVENT_NAME: "push" },
    { GITHUB_RUN_ATTEMPT: "2" },
    { DEPLOY_FREEZE: "1" },
    { GITHUB_RUN_ID: "0" },
    { GITHUB_SHA: "short" },
  ]) {
    expect(() =>
      chooseCandidate("production", { ...env, ...change }, started, ci, beta)
    ).toThrow();
  }
});

it("不合格・進行中・不正な根拠や、選んだ後に更新された記録を採用しない", () => {
  for (const change of [
    { conclusion: "failure" },
    { conclusion: "cancelled" },
    { run_attempt: 2 },
    { head_branch: "other" },
    { path: ".github/workflows/other.yml" },
    { status: "in_progress" },
    { head_sha: "b" },
    { updated_at: "invalid" },
    { updated_at: started },
    { id: 0 },
  ]) {
    expect(() => plan(change)).toThrow();
    expect(() =>
      chooseCandidate("production", env, started, { ...ci, ...change }, beta)
    ).toThrow();
  }
  expect(() => plan({ actor: { login: "other" } })).toThrow();
  expect(() => plan({ event: "push" })).toThrow();
  expect(() => plan({ head_sha: C })).toThrow();
  expect(() =>
    chooseCandidate(
      "production",
      env,
      started,
      { ...ci, event: "pull_request" },
      beta
    )
  ).toThrow();
  expect(() =>
    chooseCandidate(
      "production",
      env,
      started,
      { ...ci, updated_at: beta.created_at },
      beta
    )
  ).toThrow();
  expect(() => confirmCandidate(plan(), plan({ id: 23 }))).toThrow();
});

it("本番 A を維持し、検証記録と異なる PR、混在・自動マージ・凍結・古い承認を拒否する", () => {
  const request = pr();
  for (const change of [
    { mergedBy: "other" },
    { autoMerge: true },
    { base: "other" },
    { files: [] },
    { files: [...request.files, "app.ts"] },
    { content: "{" },
    { content: JSON.stringify({ ...plan(), sha: C }) },
    { content: JSON.stringify({ ...plan(), betaRun: 21 }) },
    { content: JSON.stringify({ ...plan(), extra: true }) },
    { content: JSON.stringify({ ...plan(), mode: "live" }) },
  ]) {
    let production = A;
    expect(() => {
      production = reviewPromotion({ ...request, ...change }, plan(), false);
    }).toThrow();
    expect(production).toBe(A);
  }
  expect(() => reviewPromotion(request, plan(), true)).toThrow();
  expect(() => reviewPromotion(request, plan({ id: 23 }), false)).toThrow();
});

it("予行は読み取り専用で、本番反映やタグの根拠にならない", () => {
  const shared = "./.github/workflows/promotion-rehearsal.yml";
  const source = readFileSync(shared, "utf8");
  const workflow = parse(source);
  expect(Object.keys(workflow.on)).toEqual(["workflow_call"]);
  expect(workflow.permissions).toEqual({ contents: "read", actions: "read" });
  expect(source).not.toMatch(
    /secrets\.|: write|environment:|wrangler deploy|--remote|gh pr create/
  );
  const steps = workflow.jobs.rehearse.steps;
  expect(
    steps
      .filter((s: { run?: string }) => s.run)
      .map((s: { run: string }) => s.run)
  ).toEqual([
    'node scripts/promotion.ts "$TARGET" select',
    expect.stringContaining('node scripts/promotion-build.ts "$TARGET"'),
    'node scripts/promotion.ts "$TARGET" finish',
  ]);
  const checkouts = steps.filter((s: { uses?: string }) =>
    s.uses?.startsWith("actions/checkout@")
  );
  expect(checkouts).toHaveLength(1);
  expect(checkouts[0].with).toEqual({
    "fetch-depth": 0,
    "persist-credentials": false,
  });
  expect(steps.at(-2).run).toMatch(
    /git merge-base --is-ancestor "\$CANDIDATE_SHA" "\$GITHUB_SHA"\s+git worktree add --detach candidate "\$CANDIDATE_SHA"\s+cd candidate\s+test .*\s+\.\/scripts\/npm-ci.sh/
  );
  expect(steps.at(-1).name).toContain("Beta の予行を確定");
  expect(steps.at(-1).env.INITIAL_CANDIDATE).toBe(
    "${{ steps.plan.outputs.candidate }}"
  );
  expect(source).not.toMatch(/always\(\)|continue-on-error/);
  for (const target of ["beta", "production"]) {
    const path = ".github/workflows/promote-" + target + ".yml";
    const raw = readFileSync(path, "utf8");
    const wf = parse(raw);
    expect(Object.keys(wf.on)).toEqual(["workflow_dispatch"]);
    expect(wf.permissions).toEqual({ contents: "read", actions: "read" });
    expect(wf.jobs).toEqual({ check: { uses: shared, with: { target } } });
    expect(wf.concurrency).toEqual({
      group: "promotion-rehearsal",
      "cancel-in-progress": false,
    });
    expect(raw).not.toMatch(
      /secrets\.|: write|environment:|wrangler deploy|--remote|gh pr create/
    );
    expect(
      deploymentOf({ ...beta, path }, [
        {
          name: "deploy (cloudflare workers @ " + B + ")",
          conclusion: "success",
          steps: [
            {
              name: "web (本体) をデプロイ",
              conclusion: "success",
              completed_at: started,
            },
          ],
        },
      ])
    ).toBeNull();
  }
});

it("最新の Beta と同じ SHA の CI を調べ、古い成功・検査抜け・履歴外を拒否する", () => {
  const latest =
    "actions/workflows/promote-beta.yml/runs?branch=main&per_page=1&event=workflow_dispatch";
  const gate = "actions/runs/11/jobs?filter=latest&per_page=100";
  const jobs = "actions/runs/22/jobs?filter=latest&per_page=100";
  const history = "compare/" + B + "..." + C + "?per_page=1";
  const records: Record<string, unknown> = {
    "actions/runs/33": {
      path: ".github/workflows/promote-production.yml",
      head_sha: C,
      created_at: started,
    },
    [latest]: { workflow_runs: [beta] },
    ["actions/workflows/ci.yml/runs?branch=main&per_page=1&event=push&head_sha=" +
    B]: { workflow_runs: [ci] },
    [history]: { status: "ahead" },
    [gate]: { jobs: [{ name: "ci-gate", conclusion: "success" }] },
    [jobs]: {
      jobs: [
        {
          conclusion: "success",
          steps: [{ name: "Beta の予行を確定", conclusion: "success" }],
        },
      ],
    },
  };
  const read = (overrides: Record<string, unknown> = {}) =>
    selectCandidate(
      "production",
      env,
      (path: string) => ({ ...records, ...overrides })[path]
    );
  expect(read()).toEqual(plan());
  expect(() => read({ [history]: { status: "diverged" } })).toThrow(/履歴/);
  expect(() => read({ [gate]: { jobs: [] } })).toThrow(/ci-gate/);
  expect(() =>
    read({ [jobs]: { jobs: [{ conclusion: "success", steps: [] }] } })
  ).toThrow(/Beta/);
  expect(() =>
    read({
      [latest]: { workflow_runs: [{ ...beta, conclusion: "failure" }, beta] },
    })
  ).toThrow(/検証記録/);
  expect(() => read({ [latest]: { workflow_runs: [] } })).toThrow(/実行記録/);
});

it("移行は空の DB にファイル名順で適用し、SQL の失敗を無視しない", () => {
  const dir = mkdtempSync(join(tmpdir(), "p5stage-migrations-"));
  try {
    expect(() => migrate(dir)).toThrow(/移行ファイル/);
    writeFileSync(join(dir, "002.sql"), "INSERT INTO sketches VALUES (1);");
    writeFileSync(
      join(dir, "001.sql"),
      "CREATE TABLE sketches (id INTEGER PRIMARY KEY);"
    );
    expect(migrate(dir)).toHaveLength(2);
    writeFileSync(join(dir, "003.sql"), "INSERT INTO sketches VALUES (1);");
    expect(() => migrate(dir)).toThrow(/UNIQUE/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
