/**
 * `check-pr-issue.mjs` の判定 (#372 / ADR 0054)。
 *
 * gh を呼ばずに、`gh pr view --json closingIssuesReferences,labels,author` の形を
 * 一時ファイルに書いて `--pr-json` で渡し、終了コードと出力を見る。
 */

import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../check-pr-issue.mjs", import.meta.url));
const REPO = "shinyaoguri/p5stage";

/** `closingIssuesReferences` の 1 件の形。 */
function ref(number: number, owner = "shinyaoguri", name = "p5stage") {
  return { number, repository: { name, owner: { login: owner } } };
}

const human = { login: "someone" };

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "check-pr-issue-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function run(pr: unknown) {
  const file = join(dir, "pr.json");
  await writeFile(file, JSON.stringify(pr));
  return spawnSync("node", [SCRIPT, "--pr-json", file, REPO], {
    encoding: "utf8",
  });
}

describe("通す", () => {
  it("このリポジトリの Issue を閉じる PR", async () => {
    const r = await run({
      closingIssuesReferences: [ref(12), ref(34)],
      labels: [],
      author: human,
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("OK: 閉じる Issue: #12 #34");
  });

  it("リポジトリ名の大文字小文字は区別しない", async () => {
    const r = await run({
      closingIssuesReferences: [ref(1, "ShinyaOguri", "P5stage")],
      labels: [],
    });
    expect(r.status).toBe(0);
  });

  it("no-issue ラベルの PR は Issue が無くても通す", async () => {
    const r = await run({
      closingIssuesReferences: [],
      labels: [{ name: "documentation" }, { name: "no-issue" }],
      author: human,
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("no-issue ラベルによる例外 PR");
  });

  it.each(["dependabot[bot]", "app/dependabot"])(
    "dependabot (%s) の PR",
    async (login) => {
      const r = await run({
        closingIssuesReferences: [],
        labels: [],
        author: { login },
      });
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("dependabot の PR");
    }
  );
});

describe("落とす", () => {
  it("Issue を閉じない PR は非 0 で終わり、直し方を出す", async () => {
    const r = await run({
      closingIssuesReferences: [],
      labels: [],
      author: human,
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("NG:");
    expect(r.stderr).toContain("Closes #<Issue 番号>");
    expect(r.stderr).toContain("no-issue");
  });

  it("項目が欠けていても落とす (例外扱いにしない)", async () => {
    expect((await run({})).status).toBe(1);
  });

  it("他のリポジトリの Issue だけを閉じる PR", async () => {
    const r = await run({
      closingIssuesReferences: [ref(5, "other", "repo")],
      labels: [],
      author: human,
    });
    expect(r.status).toBe(1);
  });

  it("似た名前のラベルは例外にしない", async () => {
    const r = await run({
      closingIssuesReferences: [],
      labels: [{ name: "no-issues" }],
    });
    expect(r.status).toBe(1);
  });
});
