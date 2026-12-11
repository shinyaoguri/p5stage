/**
 * `deploy-web.sh` の止まり方 (#666)。
 *
 * 見るのは、**D1 のマイグレーションに失敗したら本体 (apps/web) をデプロイしない**こと。
 * 以前はマイグレーションの失敗を警告にして本体のデプロイへ進んでいたので、新しい列や表を
 * 引くコードが、それの無い本番の D1 に対して動き得た。
 *
 * 本物の `wrangler` は呼ばない。マイグレーションとデプロイのコマンドを
 * `DEPLOY_MIGRATE_CMD` / `DEPLOY_WEB_CMD` で偽物に差し替え、呼ばれた順と終了コードだけを見る。
 */

import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../deploy-web.sh", import.meta.url));

let dir: string;
let calls: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "deploy-web-"));
  calls = join(dir, "calls");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** 呼ばれたら `name` を 1 行記録し、`code` で終わる偽のコマンド。 */
const fake = async (name: string, code: number): Promise<string> => {
  const path = join(dir, `${name}.sh`);
  await writeFile(
    path,
    [
      "#!/usr/bin/env bash",
      `echo ${name} >> ${JSON.stringify(calls)}`,
      `echo "${name} ran" >&2`,
      `exit ${code}`,
    ].join("\n"),
    { mode: 0o755 }
  );
  return path;
};

const called = async (): Promise<string[]> => {
  try {
    return (await readFile(calls, "utf8")).trim().split("\n").filter(Boolean);
  } catch {
    return [];
  }
};

const run = (
  migrate: string,
  deploy: string
): Promise<{ code: number | null; output: string }> =>
  new Promise((resolve, reject) => {
    const child = spawn("bash", [SCRIPT], {
      env: {
        ...process.env,
        DEPLOY_MIGRATE_CMD: migrate,
        DEPLOY_WEB_CMD: deploy,
      },
    });
    let output = "";
    child.stdout.on("data", (b: Buffer) => (output += b.toString()));
    child.stderr.on("data", (b: Buffer) => (output += b.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, output }));
  });

describe("deploy-web.sh", () => {
  it("マイグレーションが失敗したら本体をデプロイせず、その終了コードで落ちる", async () => {
    const result = await run(await fake("migrate", 7), await fake("deploy", 0));
    expect(await called()).toEqual(["migrate"]);
    expect(result.code).toBe(7);
    expect(result.output).toContain("::error::");
  });

  it("マイグレーションが通ったら、その後で本体をデプロイする", async () => {
    const result = await run(await fake("migrate", 0), await fake("deploy", 0));
    expect(await called()).toEqual(["migrate", "deploy"]);
    expect(result.code).toBe(0);
  });

  it("本体のデプロイが失敗したら、その終了コードで落ちる", async () => {
    const result = await run(await fake("migrate", 0), await fake("deploy", 5));
    expect(await called()).toEqual(["migrate", "deploy"]);
    expect(result.code).toBe(5);
  });
});

describe("ワークフローとスクリプトの整合", () => {
  const ci = readFileSync(
    fileURLToPath(new URL("../../.github/workflows/ci.yml", import.meta.url)),
    "utf8"
  );
  const deployJob =
    /\n {2}deploy:\n([\s\S]*?)\n {2}[\w-]+:\n/.exec(ci)?.[1] ?? "";

  it("deploy ジョブは本体を deploy-web.sh だけで出す", () => {
    expect(deployJob).toContain("scripts/deploy-web.sh");
    // マイグレーションや本体のデプロイを、失敗を無視して続けられる形で別に書いていない。
    // ジョブに残る `wrangler deploy` は preview (apps/preview) の 1 つだけ。
    expect(deployJob).not.toContain("d1 migrations apply");
    expect(deployJob.match(/wrangler deploy/g) ?? []).toHaveLength(1);
    expect(deployJob).not.toMatch(/continue-on-error|\|\| true/);
  });
});
