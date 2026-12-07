/**
 * `related-adrs.mjs` の拾い出し (#246)。
 *
 * 一時ディレクトリに docs/decisions だけを作り、`--root` でそこへ向けて走らせる。
 */

import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../related-adrs.mjs", import.meta.url));
const ADR = "docs/decisions";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "related-adrs-"));
  await mkdir(join(root, ADR), { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function place(name: string, body: string) {
  await writeFile(join(root, ADR, name), body);
}

function adr(title: string, status: string, ...body: string[]) {
  return [`# ${title}`, "", "## 状態", "", status, "", ...body, ""].join("\n");
}

function run(...terms: string[]) {
  const r = spawnSync(process.execPath, [SCRIPT, "--root", root, ...terms], {
    encoding: "utf8",
  });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

describe("related-adrs", () => {
  it("語を含む ADR を番号順に、題・状態・行番号付きの行で並べる", async () => {
    await place(
      "0037-live.md",
      adr("0037: ライブ", "採用 (2026-12-04)", "閲覧者数を出す")
    );
    await place(
      "0033-views.md",
      adr("0033: 閲覧数", "採用 (2026-12-02)", "", "閲覧数は作者にだけ見せる")
    );
    await place("0040-ui.md", adr("0040: UI", "採用", "関係しない"));

    const { status, out } = run("閲覧");
    expect(status).toBe(0);
    expect(out).toContain("「閲覧」: 2 件");
    expect(out).not.toContain("0040-ui.md");
    // 番号順 (ファイルを置いた順ではない)
    expect(out.indexOf("0033-views.md")).toBeLessThan(
      out.indexOf("0037-live.md")
    );
    expect(out).toContain("状態: 採用 (2026-12-02)");
    // 題の行 (1 行目) と本文 (8 行目) の両方が行番号付きで出る
    expect(out).toContain("1: # 0033: 閲覧数");
    expect(out).toContain("8: 閲覧数は作者にだけ見せる");
  });

  it("大文字と小文字を区別しない", async () => {
    await place("0010-do.md", adr("0010: DO", "採用", "Durable Object を使う"));
    expect(run("durable object").out).toContain("0010-do.md");
  });

  it("語ごとに分けて出し、当たりが無い語はそう言う", async () => {
    await place("0001-a.md", adr("0001: A", "採用", "公開範囲"));
    const { status, out } = run("公開範囲", "存在しない語");
    expect(status).toBe(0);
    expect(out).toContain("「公開範囲」: 1 件");
    expect(out).toContain("「存在しない語」: 当たる ADR は無い");
  });

  it("1 つの ADR で当たった行が多ければ、5 行までにして残りの数を言う", async () => {
    const many = Array.from({ length: 8 }, (_, i) => `いいね ${i}`);
    await place("0002-likes.md", adr("0002: B", "採用", ...many));
    const { out } = run("いいね");
    expect(out).toContain("いいね 4");
    expect(out).not.toContain("いいね 5");
    expect(out).toContain("… ほか 3 行");
  });

  it("番号で始まらないファイルは引かない", async () => {
    await place("README.md", "閲覧数");
    expect(run("閲覧数").out).toContain("当たる ADR は無い");
  });

  it("語が無ければ使い方を出して非 0 で終わる", () => {
    const { status, err } = run();
    expect(status).toBe(2);
    expect(err).toContain("使い方");
  });
});
