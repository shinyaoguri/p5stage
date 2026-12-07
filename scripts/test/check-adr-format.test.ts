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

function run() {
  const r = spawnSync(process.execPath, [SCRIPT, root], { encoding: "utf8" });
  return { status: r.status, out: r.stdout + r.stderr };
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
