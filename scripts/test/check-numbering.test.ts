/**
 * `check-numbering.mjs` の判定。
 *
 * 一時ディレクトリにリポジトリの形 (docs/decisions と apps/web/migrations) だけを作り、
 * スクリプトをそこへ向けて走らせて、終了コードと出力を見る。
 */

import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(
  new URL("../check-numbering.mjs", import.meta.url)
);
const ADR = "docs/decisions";
const MIGRATIONS = "apps/web/migrations";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "check-numbering-"));
  await mkdir(join(root, ADR), { recursive: true });
  await mkdir(join(root, MIGRATIONS), { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function place(dir: string, names: string[]) {
  for (const name of names) await writeFile(join(root, dir, name), "");
}

function run() {
  const r = spawnSync(process.execPath, [SCRIPT, root], { encoding: "utf8" });
  return { status: r.status, out: r.stdout + r.stderr };
}

describe("check-numbering", () => {
  it("番号が重ならなければ成功する", async () => {
    await place(ADR, [
      "0000-record-architecture-decisions.md",
      "0001-cloudflare-stack.md",
      "0002-gist-as-source-of-truth.md",
    ]);
    await place(MIGRATIONS, ["0001_users.sql", "0002_sketches.sql"]);
    expect(run().status).toBe(0);
  });

  it("ADR とマイグレーションが同じ番号を持つのは重なりとみなさない", async () => {
    await place(ADR, ["0014-asset-delivery-origin.md"]);
    await place(MIGRATIONS, ["0014_daily_stats.sql"]);
    expect(run().status).toBe(0);
  });

  it("番号で始まらないファイルは数えない", async () => {
    await place(ADR, [
      "0000-record-architecture-decisions.md",
      "README.md",
      "template.md",
      "00001-five-digits.md",
      "0001.md",
    ]);
    await place(MIGRATIONS, ["0001_users.sql", "README.md"]);
    expect(run().status).toBe(0);
  });

  it("ADR の番号が重なれば番号とファイル名を出して失敗する", async () => {
    await place(ADR, [
      "0024-replacing-monaco.md",
      "0025-admin-metrics.md",
      "0025-freezing-sketches.md",
    ]);
    const { status, out } = run();
    expect(status).toBe(1);
    expect(out).toContain(`${ADR} で番号 0025 が重なっている`);
    expect(out).toContain("0025-admin-metrics.md");
    expect(out).toContain("0025-freezing-sketches.md");
    expect(out).not.toContain("0024-replacing-monaco.md");
  });

  it("マイグレーションの番号が重なれば失敗する", async () => {
    await place(MIGRATIONS, [
      "0013_delivery_block.sql",
      "0014_daily_stats.sql",
      "0014_sketch_deletion.sql",
    ]);
    const { status, out } = run();
    expect(status).toBe(1);
    expect(out).toContain(`${MIGRATIONS} で番号 0014 が重なっている`);
    expect(out).toContain("0014_sketch_deletion.sql");
  });

  it("現在のリポジトリは通る", () => {
    const r = spawnSync(process.execPath, [SCRIPT], { encoding: "utf8" });
    expect(r.status).toBe(0);
  });
});
