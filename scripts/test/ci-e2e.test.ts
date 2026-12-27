import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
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
  const list = "$RUNNER_TEMP/e2e-shard.txt";
  const plan = steps.find((s: { run?: string }) =>
    s.run?.includes("e2e-shard.ts")
  );
  expect(plan.run).toBe(
    `node scripts/e2e-shard.ts \${{ matrix.shard }}/\${{ strategy.job-total }} > "${list}"`
  );
  // 担当を決められない台を、E2E の揺れとして見逃さない
  expect(plan["continue-on-error"]).toBeUndefined();
  expect(steps).toContainEqual(
    expect.objectContaining({
      id: "e2e",
      run: `npm run test:e2e -- --test-list="${list}"`,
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

it("撮影を並行に行い、マージは撮影を待たない", () => {
  expect(jobs.shots.needs).toBe("scope");
  expect(jobs.shots.if).toContain("github.event_name == 'pull_request'");
  expect(jobs.shots.steps).toContainEqual(
    expect.objectContaining({
      id: "take-shots",
      run: expect.stringContaining("npm run shots"),
    })
  );
  expect(jobs.e2e.needs).toBe("scope");
  expect(jobs["ci-gate"].needs).toEqual(["verify", "scope", "e2e"]);
});

/** ci-gate の判定のステップを走らせる。落ちたら 1 (ジョブの結論と同じ)。 */
function ciGate(input: {
  event: string;
  verify: string;
  e2e: string;
  docsOnly: string;
}): number | null {
  const needs = {
    verify: { result: input.verify },
    scope: { result: "success", outputs: { docs_only: input.docsOnly } },
    e2e: { result: input.e2e },
  };
  const steps = jobs["ci-gate"].steps.filter((s: { run?: string }) =>
    s.run?.includes("NEEDS_JSON")
  );
  expect(steps).toHaveLength(1);
  // 前のステップが落ちても、合否を出す
  expect(steps[0].if).toBe("always()");
  return spawnSync("bash", ["-ec", steps[0].run], {
    env: {
      ...process.env,
      NEEDS_JSON: JSON.stringify(needs),
      GITHUB_EVENT_NAME: input.event,
    },
  }).status;
}

it.each([
  ["pull_request", "success", "success", "false", 0],
  ["pull_request", "failure", "success", "false", 1],
  ["pull_request", "success", "failure", "false", 1],
  ["pull_request", "success", "cancelled", "false", 1],
  ["pull_request", "success", "skipped", "false", 1],
  ["pull_request", "success", "skipped", "true", 0],
  ["push", "success", "success", "false", 0],
  ["push", "failure", "success", "false", 1],
  ["push", "success", "failure", "false", 1],
  ["push", "success", "skipped", "true", 1],
] as const)(
  "%s のゲートで verify が %s、E2E が %s、文書のみが %s",
  (event, verify, e2e, docsOnly, code) => {
    expect(ciGate({ event, verify, e2e, docsOnly })).toBe(code);
  }
);

it.each([
  [
    "文書のみ",
    [[{ filename: "docs/a" }], [{ filename: "README.md" }]],
    2,
    true,
  ],
  ["昇格の記録のみ", [[{ filename: ".github/promotions/a.json" }]], 1, true],
  [
    "ワークフローを含む",
    [[{ filename: ".github/workflows/ci.yml" }]],
    1,
    false,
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
    mkdirSync(join(cwd, "scripts"));
    copyFileSync(
      new URL("../share-shots.ts", import.meta.url),
      join(cwd, "scripts/share-shots.ts")
    );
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
