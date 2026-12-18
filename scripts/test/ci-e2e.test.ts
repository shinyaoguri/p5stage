import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parse } from "yaml";

const { jobs } = parse(
  readFileSync(
    new URL("../../.github/workflows/ci.yml", import.meta.url),
    "utf8"
  )
);

it("16 台すべてが走り切り、通常の E2E を分担する", () => {
  const { strategy, steps } = jobs.e2e;
  expect(strategy).toMatchObject({
    "fail-fast": false,
    matrix: { shard: Array.from({ length: 16 }, (_, i) => i + 1) },
  });
  expect(steps).toContainEqual(
    expect.objectContaining({
      id: "e2e",
      run: "npm run test:e2e -- --shard=${{ matrix.shard }}/${{ strategy.job-total }}",
      "continue-on-error": "${{ github.event_name == 'push' }}",
    })
  );
  const retry = steps.find((s: { id?: string }) => s.id === "e2e-rerun");
  expect(retry.run).toContain("--last-failed --retries=0");
  expect(retry.if).toContain("steps.e2e.outcome == 'failure'");
  for (const step of steps) {
    if (step.uses?.startsWith("actions/upload-artifact"))
      expect(step.with.name).toContain("${{ matrix.shard }}");
  }
});

it("撮影を並行に行い、マージもデプロイも撮影を待たない", () => {
  expect(jobs.shots.needs).toBe("scope");
  expect(jobs.shots.if).toContain("github.event_name == 'pull_request'");
  expect(jobs.shots.steps).toContainEqual(
    expect.objectContaining({
      id: "take-shots",
      run: expect.stringContaining("npm run shots"),
    })
  );
  expect(jobs.e2e.needs).toBe("scope");
  expect(jobs.deploy.needs).toEqual(["verify", "e2e"]);
  expect(jobs["ci-gate"].needs).toEqual(["verify", "scope", "e2e", "deploy"]);
});

/**
 * ci-gate の判定のステップをすべて走らせ、どれか 1 つでも落ちたら 1 (ジョブの結論と同じ)。
 * `plan` は verify が決めた「この push を反映するか」で、undefined なら出力が無い。
 */
function ciGate(input: {
  event: string;
  verify?: string;
  e2e: string;
  docsOnly?: string;
  plan?: string | undefined;
  deploy: string;
}): number {
  const needs = {
    verify: {
      result: input.verify ?? "success",
      outputs: input.plan === undefined ? {} : { deploy: input.plan },
    },
    scope: {
      result: "success",
      outputs: { docs_only: input.docsOnly ?? "false" },
    },
    e2e: { result: input.e2e },
    deploy: { result: input.deploy },
  };
  const steps = jobs["ci-gate"].steps.filter((s: { run?: string }) =>
    s.run?.includes("NEEDS_JSON")
  );
  expect(steps.length).toBeGreaterThan(0);
  const codes = steps.map((step: { run: string; if: string }) => {
    // 前のステップが落ちても、それぞれの合否を出す
    expect(step.if).toBe("always()");
    return spawnSync("bash", ["-ec", step.run], {
      env: {
        ...process.env,
        NEEDS_JSON: JSON.stringify(needs),
        GITHUB_EVENT_NAME: input.event,
      },
    }).status;
  });
  return codes.every((code: number | null) => code === 0) ? 0 : 1;
}

it.each([
  ["pull_request", "success", "false", "skipped", 0],
  ["pull_request", "failure", "false", "skipped", 1],
  ["pull_request", "cancelled", "false", "skipped", 1],
  ["pull_request", "skipped", "false", "skipped", 1],
  ["pull_request", "skipped", "true", "skipped", 0],
  ["push", "success", "false", "success", 0],
  ["push", "success", "false", "skipped", 1],
  ["push", "success", "false", "failure", 1],
  ["push", "success", "false", "cancelled", 1],
  ["push", "skipped", "true", "success", 1],
] as const)(
  "%s のゲートで E2E が %s、文書のみが %s、deploy が %s",
  (event, e2e, docsOnly, deploy, code) => {
    // push は反映する (既定) と決めた場合。PR では決めるステップが走らず、出力が無い
    const plan = event === "push" ? "true" : undefined;
    expect(ciGate({ event, e2e, docsOnly, plan, deploy })).toBe(code);
  }
);

it.each([
  ["反映しないと決めて skip した", "success", "success", "false", "skipped", 0],
  ["反映しないと決めたのに出た", "success", "success", "false", "success", 1],
  ["反映しなくても E2E の失敗", "success", "failure", "false", "skipped", 1],
  ["反映しなくても verify の失敗", "failure", "success", "false", "skipped", 1],
  ["決めた結果が読めない", "success", "success", undefined, "skipped", 1],
] as const)(
  "main のゲート (時間指定・凍結 — #832): %s",
  (_, verify, e2e, plan, deploy, code) => {
    expect(ciGate({ event: "push", verify, e2e, plan, deploy })).toBe(code);
  }
);

it.each([
  [
    "文書のみ",
    [[{ filename: "docs/a" }], [{ filename: "README.md" }]],
    2,
    true,
  ],
  [
    "実装の変更を含む",
    [[{ filename: "docs/a" }, { filename: "app.ts" }]],
    2,
    false,
  ],
  ["変更一覧が途中まで", [[{ filename: "docs/a" }]], 2, false],
  [
    "実装を文書へ移動",
    [[{ filename: "docs/a", previous_filename: "app.ts" }]],
    1,
    false,
  ],
  ["取得失敗", null, 1, false],
] as const)("省略の判定で %s", (_, pages, count, skip) => {
  const cwd = mkdtempSync(join(tmpdir(), "ci-scope-"));
  try {
    const gh = pages ? 'gh() { echo "$PAGES"; }' : "gh() { return 1; }";
    const proc = spawnSync(
      "bash",
      ["-ec", gh + "\n" + jobs.scope.steps[0].run],
      {
        cwd,
        env: {
          PATH: process.env.PATH,
          GITHUB_OUTPUT: "output",
          GITHUB_EVENT_NAME: "pull_request",
          PAGES: JSON.stringify(pages),
          EXPECTED: String(count),
        },
      }
    );
    expect(proc.status).toBe(0);
    expect(readFileSync(join(cwd, "output"), "utf8").trim()).toBe(
      "docs_only=" + skip
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("画像差分は文書のみを除く PR の shots に閉じ、共有用の秘密なしでも要約する", () => {
  expect(jobs.shots.if).toContain("needs.scope.outputs.docs_only != 'true'");
  expect(jobs.shots.permissions).toEqual({
    contents: "read",
    "pull-requests": "write",
  });
  const step = (id: string) =>
    jobs.shots.steps.find((s: { id?: string }) => s.id === id);
  for (const id of ["visual-base", "visual-report"]) {
    expect(step(id)["continue-on-error"]).toBe(true);
    expect(JSON.stringify(step(id))).not.toContain("secrets.");
  }
  expect(step("visual-base").env.BASE_SHA).toContain(
    "github.event.pull_request.base.sha"
  );
  expect(step("visual-report").run).toContain("GITHUB_STEP_SUMMARY");
  const cwd = mkdtempSync(join(tmpdir(), "visual-summary-"));
  try {
    const proc = spawnSync("bash", ["-ec", step("shots").run], {
      cwd,
      env: { PATH: process.env.PATH },
    });
    expect(proc.status).toBe(0);
    expect(proc.stdout.toString()).toContain("共有しません");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
