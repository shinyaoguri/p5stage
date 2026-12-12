/**
 * `e2e-flaky-report.mjs` (#601)。
 *
 * 入力は Playwright 1.65 の JSON reporter の形 (揺れる・落ちる・通る・飛ばすテストを
 * 実際に回して出した出力から、使う項目だけを残したもの)。
 */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

// @ts-expect-error -- JS のスクリプト (型定義を持たない)。
import * as flakyReport from "../e2e-flaky-report.mjs";

const { collectUnstable, firstErrorLine, renderMarkdown } = flakyReport;

const SCRIPT = fileURLToPath(
  new URL("../e2e-flaky-report.mjs", import.meta.url)
);

const passed = (retry: number) => ({ status: "passed", retry });
const failed = (retry: number, message: string) => ({
  status: "failed",
  retry,
  error: { message },
});

function spec(
  title: string,
  line: number,
  status: string,
  results: object[],
  file = "editor.spec.ts"
) {
  return { title, file, line, tests: [{ status, results }] };
}

/** 揺れ 1・失敗 1・通過 1・スキップ 1。揺れは describe を 2 段くぐる。 */
function report() {
  return {
    config: {
      rootDir: "/repo/e2e",
      configFile: "/repo/playwright.config.ts",
    },
    suites: [
      {
        title: "editor.spec.ts",
        file: "editor.spec.ts",
        specs: [
          spec("通る", 8, "expected", [passed(0)]),
          spec("飛ばす", 9, "skipped", [{ status: "skipped", retry: 0 }]),
        ],
        suites: [
          {
            title: "外側",
            file: "editor.spec.ts",
            specs: [
              spec("落ちる", 6, "unexpected", [
                failed(0, "\u001b[31m最初の失敗\u001b[39m"),
                failed(1, "\u001b[2mError:\u001b[22m 二度目の失敗\n\n詳細"),
              ]),
            ],
            suites: [
              {
                title: "内側",
                file: "editor.spec.ts",
                specs: [
                  spec("揺れる", 4, "flaky", [
                    failed(0, "Timeout 15000ms exceeded."),
                    passed(1),
                  ]),
                ],
              },
            ],
          },
        ],
      },
      {
        title: "aaa.spec.ts",
        file: "aaa.spec.ts",
        specs: [
          spec(
            "別のファイルで揺れる",
            20,
            "flaky",
            [{ status: "timedOut", retry: 0 }, passed(1)],
            "aaa.spec.ts"
          ),
        ],
      },
    ],
    errors: [],
    stats: { expected: 1, skipped: 1, unexpected: 1, flaky: 2 },
  };
}

describe("collectUnstable", () => {
  it("揺れと失敗だけを、describe を含む名前とリポジトリからのパスで抜く", () => {
    expect(collectUnstable(report())).toEqual([
      {
        status: "failed",
        title: "外側 › 落ちる",
        file: "e2e/editor.spec.ts",
        line: 6,
        attempts: 2,
        error: "Error: 二度目の失敗",
      },
      {
        status: "flaky",
        title: "別のファイルで揺れる",
        file: "e2e/aaa.spec.ts",
        line: 20,
        attempts: 2,
        error: "timedOut",
      },
      {
        status: "flaky",
        title: "外側 › 内側 › 揺れる",
        file: "e2e/editor.spec.ts",
        line: 4,
        attempts: 2,
        error: "Timeout 15000ms exceeded.",
      },
    ]);
  });

  it("揺れも失敗も無ければ空", () => {
    expect(
      collectUnstable({
        suites: [
          {
            title: "a.spec.ts",
            file: "a.spec.ts",
            specs: [spec("通る", 1, "expected", [passed(0)], "a.spec.ts")],
          },
        ],
      })
    ).toEqual([]);
  });

  it("config に置き場が無ければ JSON のファイル名のまま", () => {
    const r = report();
    delete (r as { config?: unknown }).config;
    expect(collectUnstable(r)[0]?.file).toBe("editor.spec.ts");
  });
});

describe("firstErrorLine", () => {
  it("色を落とし、最初の空でない行を返す", () => {
    expect(firstErrorLine("\n  \u001b[31mexpect\u001b[39m(x)\n2 行目")).toBe(
      "expect(x)"
    );
  });

  it("長い行は切り詰める", () => {
    const line = firstErrorLine("x".repeat(500));
    expect(line).toHaveLength(120);
    expect(line.endsWith("…")).toBe(true);
  });

  it("空なら空", () => {
    expect(firstErrorLine(undefined)).toBe("");
  });
});

describe("renderMarkdown", () => {
  it("数と表を出し、表のセルを壊す文字を逃がす", () => {
    const r = report();
    const unstable = collectUnstable(r);
    unstable[0]!.title = "a | b";
    const md = renderMarkdown(r, unstable, "E2E");
    expect(md).toContain("### E2E");
    expect(md).toContain("通過 1 / **揺れ 2** / **失敗 1** / スキップ 1");
    expect(md).toContain(
      "| ❌ 失敗 | a \\| b | `e2e/editor.spec.ts:6` | 2 | Error: 二度目の失敗 |"
    );
    expect(md).toContain(
      "| ⚠️ 揺れ | 外側 › 内側 › 揺れる | `e2e/editor.spec.ts:4` | 2 |"
    );
  });

  it("バックスラッシュを先に逃がし、セルの区切りを作らせない (CodeQL #5)", () => {
    const r = report();
    const unstable = collectUnstable(r);
    unstable[0]!.title = "a\\| b \\ c";
    const md = renderMarkdown(r, unstable, "E2E");
    expect(md).toContain(
      "| ❌ 失敗 | a\\\\\\| b \\\\ c | `e2e/editor.spec.ts:6` |"
    );
  });

  it("揺れも失敗も無ければ表を出さない", () => {
    const md = renderMarkdown(
      { stats: { expected: 3, flaky: 0, unexpected: 0, skipped: 0 } },
      [],
      "E2E"
    );
    expect(md).toContain("揺れたテスト・落ちたテストは無い。");
    expect(md).not.toContain("| 結果 |");
  });

  it("テストの外で起きたエラー (サーバの起動など) を出す", () => {
    const md = renderMarkdown(
      {
        errors: [
          {
            message: "Error: Timed out waiting 180000ms from config.webServer.",
          },
        ],
      },
      [],
      "E2E"
    );
    expect(md).toContain(
      "- Error: Timed out waiting 180000ms from config.webServer."
    );
  });
});

describe("CLI", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "e2e-flaky-report-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("summary を標準出力に、抜いた一覧を --json に書く", async () => {
    const input = join(dir, "results.json");
    const output = join(dir, "flaky.json");
    await writeFile(input, JSON.stringify(report()));

    const run = spawnSync(
      process.execPath,
      [SCRIPT, input, "--title", "回し直し", "--json", output],
      { encoding: "utf8" }
    );

    expect(run.status).toBe(0);
    expect(run.stdout).toContain("### 回し直し");
    const written = JSON.parse(await readFile(output, "utf8"));
    expect(written.stats.flaky).toBe(2);
    expect(written.tests).toHaveLength(3);
  });

  it("揺れも失敗も無い回は --json を書かない (artifact を残さない)", async () => {
    const input = join(dir, "results.json");
    const output = join(dir, "flaky.json");
    await writeFile(
      input,
      JSON.stringify({ suites: [], stats: { expected: 3 }, errors: [] })
    );

    const run = spawnSync(process.execPath, [SCRIPT, input, "--json", output], {
      encoding: "utf8",
    });

    expect(run.status).toBe(0);
    expect(existsSync(output)).toBe(false);
  });

  it("結果のファイルが無くても落ちずに、その旨を書く", () => {
    const run = spawnSync(process.execPath, [SCRIPT, join(dir, "none.json")], {
      encoding: "utf8",
    });

    expect(run.status).toBe(0);
    expect(run.stdout).toContain("結果のファイル");
  });

  it("知らない引数は 2 で終わる", () => {
    const run = spawnSync(process.execPath, [SCRIPT, "x.json", "--nope", "1"], {
      encoding: "utf8",
    });
    expect(run.status).toBe(2);
  });
});
