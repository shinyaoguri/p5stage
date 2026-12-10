/**
 * `check-issue-milestones.mjs` の判定 (#495 / ADR 0072)。
 *
 * gh を呼ばずに、`gh issue list --json number,title,state,labels,milestone` の形を
 * 一時ファイルに書いて `--issues-json` で渡し、終了コードと出力を見る。
 */

import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(
  new URL("../check-issue-milestones.mjs", import.meta.url)
);

function issue(
  number: number,
  {
    milestone = null as string | null,
    labels = [] as string[],
    state = "OPEN",
  } = {}
) {
  return {
    number,
    title: `Issue ${number}`,
    state,
    labels: labels.map((name) => ({ name })),
    milestone: milestone ? { title: milestone } : null,
  };
}

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "check-issue-milestones-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function run(issues: unknown) {
  const file = join(dir, "issues.json");
  await writeFile(file, JSON.stringify(issues));
  return spawnSync("node", [SCRIPT, "--issues-json", file], {
    encoding: "utf8",
  });
}

describe("通す", () => {
  it("すべて Milestone に入っている", async () => {
    const r = await run([
      issue(1, { milestone: "スタジオ" }),
      issue(2, { milestone: "v2 以降" }),
    ]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("OK:");
  });

  it("未完了の Issue が 0 件", async () => {
    const r = await run([]);
    expect(r.status).toBe(0);
  });

  it("dependencies ラベルの Issue は Milestone が無くてよい", async () => {
    const r = await run([issue(8, { labels: ["dependencies"] })]);
    expect(r.status).toBe(0);
  });

  it("freshness ラベルの Issue (週次 workflow の自動起票) は Milestone が無くてよい", async () => {
    const r = await run([issue(9, { labels: ["freshness"] })]);
    expect(r.status).toBe(0);
  });

  it("閉じた Issue は見ない", async () => {
    const r = await run([issue(3, { state: "CLOSED" })]);
    expect(r.status).toBe(0);
  });
});

describe("落とす", () => {
  it("Milestone の無い Issue を番号順に挙げる", async () => {
    const r = await run([
      issue(30),
      issue(5, { milestone: "開発基盤" }),
      issue(12, { labels: ["enhancement"] }),
    ]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("2 件");
    expect(r.stderr.indexOf("#12 Issue 12")).toBeGreaterThan(-1);
    expect(r.stderr.indexOf("#12")).toBeLessThan(r.stderr.indexOf("#30"));
    expect(r.stderr).not.toContain("#5 ");
    expect(r.stderr).toContain("gh issue edit");
  });

  it("例外でないラベルが付いていても落とす", async () => {
    const r = await run([issue(7, { labels: ["bug", "status: in progress"] })]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("#7");
  });
});
