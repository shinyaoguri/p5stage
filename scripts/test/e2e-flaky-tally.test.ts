/**
 * `e2e-flaky-tally.mjs` (#601 / ADR 0104 の決定 4)。
 *
 * gh は呼ばない。artifact を落としてきた後の形を `--entries-json` か関数へ直に渡す。
 */

import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

// @ts-expect-error -- JS のスクリプト (型定義を持たない)。
import * as flakyTally from "../e2e-flaky-tally.mjs";

const { tally, render } = flakyTally;

const SCRIPT = fileURLToPath(
  new URL("../e2e-flaky-tally.mjs", import.meta.url)
);

const A = { title: "外側 › 揺れる", file: "e2e/a.spec.ts" };
const B = { title: "落ちる", file: "e2e/b.spec.ts" };

function entry(
  runId: number,
  onMain: boolean,
  tests: { status: string; title: string; file: string; line?: number }[],
  createdAt = `2026-12-0${runId}T00:00:00Z`
) {
  return { runId, onMain, createdAt, tests };
}

describe("tally", () => {
  it("分割前と分割後の揺れだけを集める", () => {
    expect(
      [
        "e2e-flaky",
        "e2e-flaky-1",
        "e2e-flaky-2",
        "e2e-failure-1",
        "e2e-flaky-old",
      ].filter(flakyTally.isFlakyArtifact)
    ).toEqual(["e2e-flaky", "e2e-flaky-1", "e2e-flaky-2"]);
  });

  it("揺れは main でも PR でも、失敗は main の回だけ数える", () => {
    const rows = tally([
      entry(1, false, [{ ...A, status: "flaky", line: 10 }]),
      entry(2, true, [{ ...A, status: "flaky", line: 10 }]),
      entry(3, true, [
        { ...A, status: "failed", line: 12 },
        { ...B, status: "failed", line: 5 },
      ]),
      // PR で落ちた回は数えない (その PR の不具合のことがある)
      entry(4, false, [{ ...B, status: "failed", line: 5 }]),
    ]);

    expect(rows).toEqual([
      {
        ...A,
        line: 12,
        count: 3,
        flaky: 2,
        failedOnMain: 1,
        lastSeen: "2026-12-03T00:00:00Z",
      },
      {
        ...B,
        line: 5,
        count: 1,
        flaky: 0,
        failedOnMain: 1,
        lastSeen: "2026-12-03T00:00:00Z",
      },
    ]);
  });

  it("1 回の CI で同じテストは 1 回まで", () => {
    const rows = tally([
      entry(1, true, [
        { ...A, status: "flaky" },
        { ...A, status: "failed" },
      ]),
    ]);
    expect(rows[0]?.count).toBe(1);
  });

  it("行がずれても、同じファイルの同じ名前なら同じテストとして数える", () => {
    const rows = tally([
      entry(1, false, [{ ...A, status: "flaky", line: 10 }]),
      entry(2, false, [{ ...A, status: "flaky", line: 30 }]),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.line).toBe(30);
  });
});

describe("render", () => {
  it("しきい値以上を候補に、未満を別の表に出す", () => {
    const rows = tally([
      entry(1, false, [{ ...A, status: "flaky" }]),
      entry(2, false, [{ ...A, status: "flaky" }]),
      entry(3, true, [
        { ...A, status: "failed" },
        { ...B, status: "failed" },
      ]),
    ]);
    const md = render(rows, { days: 7, threshold: 3, runs: 3 });
    expect(md).toContain("揺れや失敗のあった CI: 3 回");
    expect(md).toContain("**隔離の候補 (3 回以上): 1 件**");
    expect(md).toContain(
      "| 3 | 外側 › 揺れる | `e2e/a.spec.ts:0` | 揺れ 2 / main で失敗 1 | 2026-12-03 |"
    );
    expect(md).toContain("3 回未満: 1 件");
  });

  it("バックスラッシュを先に逃がし、セルの区切りを作らせない (CodeQL #6)", () => {
    const t = { title: "a\\| b \\ c", file: "e2e/a.spec.ts" };
    const rows = tally([entry(1, false, [{ ...t, status: "flaky" }])]);
    const md = render(rows, { days: 7, threshold: 1, runs: 1 });
    expect(md).toContain("| 1 | a\\\\\\| b \\\\ c | `e2e/a.spec.ts:0` |");
  });

  it("候補が無ければそう書く", () => {
    const md = render([], { days: 7, threshold: 3, runs: 0 });
    expect(md).toContain("隔離の候補 (3 回以上) は無い。");
    expect(md).not.toContain("| 回数 |");
  });
});

describe("CLI", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "e2e-flaky-tally-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function run(entries: object[], ...args: string[]) {
    const file = join(dir, "entries.json");
    await writeFile(file, JSON.stringify(entries));
    return spawnSync(
      process.execPath,
      [SCRIPT, "--entries-json", file, ...args],
      { encoding: "utf8" }
    );
  }

  it("候補があれば 1 で終わる", async () => {
    const result = await run(
      [1, 2, 3].map((n) => entry(n, false, [{ ...A, status: "flaky" }]))
    );
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("隔離の候補 (3 回以上): 1 件");
  });

  it("2 台の結果は同じ CI として数え、別のテストも拾う", async () => {
    const result = await run(
      [
        entry(1, true, [{ ...A, status: "flaky" }]),
        entry(1, true, [
          { ...A, status: "flaky" },
          { ...B, status: "failed" },
        ]),
      ],
      "--threshold",
      "2"
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("揺れや失敗のあった CI: 1 回");
    expect(result.stdout).toContain(B.title);
  });

  it("候補が無ければ 0 で終わる", async () => {
    const result = await run([entry(1, false, [{ ...A, status: "flaky" }])]);
    expect(result.status).toBe(0);
  });

  it("--threshold でしきい値を変えられる", async () => {
    const result = await run(
      [entry(1, false, [{ ...A, status: "flaky" }])],
      "--threshold",
      "1"
    );
    expect(result.status).toBe(1);
  });

  it("しきい値が数でなければ 2 で終わる", async () => {
    const result = await run([], "--threshold", "x");
    expect(result.status).toBe(2);
  });
});
