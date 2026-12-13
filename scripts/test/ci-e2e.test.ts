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

it.each([
  ["pull_request", "success", "false", "skipped", 0],
  ["pull_request", "failure", "false", "skipped", 1],
  ["pull_request", "cancelled", "false", "skipped", 1],
  ["pull_request", "skipped", "false", "skipped", 1],
  ["pull_request", "skipped", "true", "skipped", 0],
  ["push", "success", "false", "success", 0],
  ["push", "success", "false", "skipped", 1],
  ["push", "skipped", "true", "success", 1],
] as const)(
  "%s のゲートで E2E が %s、文書のみが %s、deploy が %s",
  (event, result, docsOnly, deploy, code) => {
    const step = jobs["ci-gate"].steps.at(-1);
    const needs = {
      verify: { result: "success" },
      scope: { result: "success", outputs: { docs_only: docsOnly } },
      e2e: { result },
      deploy: { result: deploy },
    };
    const proc = spawnSync("bash", ["-ec", step.run], {
      env: {
        ...process.env,
        NEEDS_JSON: JSON.stringify(needs),
        GITHUB_EVENT_NAME: event,
      },
    });
    expect(proc.status).toBe(code);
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
