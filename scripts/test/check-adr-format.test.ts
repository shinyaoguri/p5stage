/**
 * `check-adr-format.mjs` の判定 (#246)。
 *
 * 一時ディレクトリに docs/decisions だけを作り、スクリプトをそこへ向けて走らせて、
 * 終了コードと出力を見る。
 */

import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(
  new URL("../check-adr-format.mjs", import.meta.url)
);
const ADR = "docs/decisions";

/** 4 節の書式 (節を求める前の ADR の形)。 */
const FOUR_SECTIONS =
  "# 題\n\n## 状態\n\n採用\n\n## 文脈\n\n## 決定\n\n## 影響\n";
/** 「関係する ADR」の節を持つ書式。 */
const WITH_RELATED = `${FOUR_SECTIONS}\n## 関係する ADR\n\n- ADR 0033 決定 6: 矛盾しない\n`;

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "check-adr-format-"));
  await mkdir(join(root, ADR), { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function place(name: string, body: string) {
  await writeFile(join(root, ADR, name), body);
}

function run(...flags: string[]) {
  const r = spawnSync(process.execPath, [SCRIPT, ...flags, root], {
    encoding: "utf8",
  });
  return { status: r.status, out: r.stdout + r.stderr };
}

/** 状態の行だけを差し替えた「関係する ADR」付きの ADR。 */
function withState(state: string): string {
  return WITH_RELATED.replace("## 状態\n\n採用\n", `## 状態\n\n${state}\n`);
}

describe("check-adr-format", () => {
  it("0049 以降の ADR に節があれば成功する", async () => {
    await place("0049-new.md", WITH_RELATED);
    await place("0050-newer.md", WITH_RELATED);
    expect(run().status).toBe(0);
  });

  it("0049 以降の ADR に節が無ければ、そのファイルを挙げて失敗する", async () => {
    await place("0049-with.md", WITH_RELATED);
    await place("0050-without.md", FOUR_SECTIONS);
    const { status, out } = run();
    expect(status).toBe(1);
    expect(out).toContain("0050-without.md");
    expect(out).not.toContain("0049-with.md");
  });

  it("0048 以前の ADR には節を求めない (遡らない)", async () => {
    await place("0000-record-architecture-decisions.md", FOUR_SECTIONS);
    await place("0048-old.md", FOUR_SECTIONS);
    expect(run().status).toBe(0);
  });

  it("見出しの階層違いや本文中の語は節とみなさない", async () => {
    await place(
      "0049-h3.md",
      `${FOUR_SECTIONS}\n### 関係する ADR\n\n- ADR 0033: 矛盾しない\n`
    );
    await place(
      "0050-prose.md",
      `${FOUR_SECTIONS}\n本文で ## 関係する ADR と書いただけ\n`
    );
    const { status, out } = run();
    expect(status).toBe(1);
    expect(out).toContain("0049-h3.md");
    expect(out).toContain("0050-prose.md");
  });

  it("番号で始まらないファイルは見ない", async () => {
    await place("README.md", FOUR_SECTIONS);
    await place("template.md", FOUR_SECTIONS);
    expect(run().status).toBe(0);
  });
});

describe("check-adr-format の状態の語彙 (#603 / ADR 0114)", () => {
  it("試行・採用・廃止・置換で始まる状態は通す (日付や補足が続いてよい)", async () => {
    await place(
      "0049-trial.md",
      withState("試行 (2026-12-12)。#603 で決めた。")
    );
    await place(
      "0050-adopted.md",
      withState("採用 (2026-12-12)。#603 で決めた。")
    );
    await place("0051-retired.md", withState("廃止 (2026-12-12)。"));
    await place(
      "0052-replaced.md",
      withState("置換 (2026-12-06) — ADR 0043 に置き換えた。")
    );
    // 節を求める前の ADR も状態の語彙は見る。日付の無い「採用」も通す。
    await place("0001-old.md", FOUR_SECTIONS);
    expect(run().status).toBe(0);
  });

  it("語彙に無い状態は、番号の古い ADR でもファイルを挙げて失敗する", async () => {
    await place("0001-proposed.md", FOUR_SECTIONS.replace("採用", "提案"));
    await place("0049-confirmed.md", withState("確定 (2026-12-12)"));
    await place("0050-ok.md", withState("採用 (2026-12-12)"));
    const { status, out } = run();
    expect(status).toBe(1);
    expect(out).toContain("0001-proposed.md");
    expect(out).toContain("0049-confirmed.md");
    expect(out).not.toContain("0050-ok.md");
  });

  it("語の途中で切れた語 (採用済み など) は語彙とみなさない", async () => {
    await place("0049-suffix.md", withState("採用済み (2026-12-12)"));
    const { status, out } = run();
    expect(status).toBe(1);
    expect(out).toContain("0049-suffix.md");
  });

  it("状態の節が無い・空なら失敗する", async () => {
    await place("0049-none.md", WITH_RELATED.replace("## 状態\n\n採用\n", ""));
    await place("0050-empty.md", WITH_RELATED.replace("採用\n", ""));
    const { status, out } = run();
    expect(status).toBe(1);
    expect(out).toContain("0049-none.md");
    expect(out).toContain("0050-empty.md");
  });

  it("試行には始めた日 (試行 (YYYY-MM-DD)) を求める", async () => {
    await place("0049-undated.md", withState("試行。#603 で決めた。"));
    const { status, out } = run();
    expect(status).toBe(1);
    expect(out).toContain("0049-undated.md");
  });
});

describe("check-adr-format --stale-trials (#603 / ADR 0114)", () => {
  it("始めた日から指定の日数を過ぎた試行を挙げて失敗する", async () => {
    await place("0049-old-trial.md", withState("試行 (2026-12-01)"));
    await place("0050-new-trial.md", withState("試行 (2026-12-10)"));
    await place("0051-adopted.md", withState("採用 (2026-11-01)"));
    const { status, out } = run("--stale-trials=7", "--today=2026-12-12");
    expect(status).toBe(1);
    expect(out).toContain("0049-old-trial.md");
    expect(out).not.toContain("0050-new-trial.md");
    expect(out).not.toContain("0051-adopted.md");
  });

  it("ちょうど指定の日数の試行は挙げる (境界)", async () => {
    await place("0049-edge.md", withState("試行 (2026-12-05)"));
    await place("0050-day-before.md", withState("試行 (2026-12-06)"));
    const { status, out } = run("--stale-trials=7", "--today=2026-12-12");
    expect(status).toBe(1);
    expect(out).toContain("0049-edge.md");
    expect(out).not.toContain("0050-day-before.md");
  });

  it("過ぎた試行が無ければ成功する", async () => {
    await place("0049-new-trial.md", withState("試行 (2026-12-10)"));
    expect(run("--stale-trials=7", "--today=2026-12-12").status).toBe(0);
  });

  it("日数が数でなければ使い方を出して失敗する", async () => {
    await place("0049-new-trial.md", withState("試行 (2026-12-10)"));
    const { status, out } = run("--stale-trials=abc");
    expect(status).toBe(2);
    expect(out).toContain("--stale-trials");
  });
});
