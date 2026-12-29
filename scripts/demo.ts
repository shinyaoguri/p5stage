/**
 * PR のデモ (#1607 / ADR 1607) を作って配る。
 *
 * - `node scripts/demo.ts build <PR番号>`: ビルドし、見本と実行環境を入れ、PR の接続先を書き入れる
 * - `node scripts/demo.ts deploy <PR番号>`: `build` の結果を PR の場所へ配る。CI が呼ぶ
 * - `node scripts/demo.ts setup`: 場所の Worker と入口を作り、合言葉を決める。持ち主が打つ
 *   (docs/operations.md の「PR のデモ」)。打ち直すと合言葉が変わる
 *
 * Node で直接動かす (型注釈は実行時に落とされる)。
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { PASS_COOKIE, edgeMark } from "../apps/demo-gate/src/pass.ts";
import {
  DEMO_SLOTS,
  demoSlot,
  demoWorkerName,
} from "../packages/shared/src/demo.ts";
import {
  environmentOrigins,
  isDemoName,
} from "../packages/shared/src/environment.ts";
import { writeDemoSeed } from "./demo-seed.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const WEB = `${ROOT}apps/web/`;
const CONFIG = `${WEB}dist/server/wrangler.json`;
const CLIENT = `${WEB}dist/client/_demo/`;

interface Config {
  name: string;
  vars: Record<string, string>;
  [field: string]: unknown;
}

/** ビルドされた設定を、この PR のものにする。 */
export function demoConfig(built: Config, pr: number): Config {
  const name = `pr${pr}-demo`;
  if (!isDemoName(name)) throw new Error(`PR の番号ではありません: ${pr}`);
  // 本番などの設定でビルドしたものを、デモとして配らない。
  if (!/^p5stage-demo(-\d)?$/.test(built.name))
    throw new Error("P5STAGE_TARGET=demo でビルドした設定ではありません");
  return {
    ...built,
    name: demoWorkerName(demoSlot(pr)),
    vars: {
      ...built.vars,
      P5STAGE_ENVIRONMENT: name,
      ...environmentOrigins(name),
    },
  };
}

function run(command: string, args: string[], env = {}): void {
  const { status, error } = spawnSync(command, args, {
    cwd: ROOT,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  if (error) throw error;
  if (status !== 0) throw new Error(`失敗しました: ${command} ${args[0]}`);
}

function configure(pr: number): void {
  const built = JSON.parse(readFileSync(CONFIG, "utf8")) as Config;
  writeFileSync(CONFIG, JSON.stringify(demoConfig(built, pr)));
}

async function build(pr: number): Promise<void> {
  run("npm", ["run", "build", "-w", "@p5stage/web"], {
    P5STAGE_TARGET: "demo",
  });
  run("npm", ["run", "build:client", "-w", "@p5stage/preview"]);
  cpSync(`${ROOT}apps/preview/dist/client`, `${CLIENT}runner`, {
    recursive: true,
  });
  await writeDemoSeed(`${CLIENT}seed.json`);
  configure(pr);
}

function deploy(): void {
  run("npx", ["wrangler", "deploy", "-c", CONFIG]);
}

/** ファイアウォールの規則。通行証の印が無い要求を、Worker に届く前 (課金の前) に断る。 */
export function firewallRule(mark: string): string {
  return [
    'ends_with(http.host, "-demo.p5stage.org")',
    `not http.cookie contains "${PASS_COOKIE}=${mark}."`,
    'http.request.method ne "OPTIONS"',
    'http.request.uri.path ne "/_demo/login"',
    'not (starts_with(http.host, "assets-") and starts_with(http.request.uri.path, "/a/"))',
  ].join(" and ");
}

/** 場所を全部作ってから入口を作る。入口は、つなぐ先の Worker が無いと作れない。 */
async function setup(): Promise<void> {
  await build(DEMO_SLOTS);
  for (let slot = 0; slot < DEMO_SLOTS; slot++) {
    configure(DEMO_SLOTS + slot);
    deploy();
  }

  const phrase = randomBytes(18).toString("base64url");
  const work = mkdtempSync(join(tmpdir(), "p5stage-demo-"));
  try {
    const secrets = join(work, "secrets.json");
    writeFileSync(secrets, JSON.stringify({ DEMO_PASSPHRASE: phrase }), {
      mode: 0o600,
    });
    run("npx", [
      "wrangler",
      "deploy",
      "-c",
      `${ROOT}apps/demo-gate/wrangler.jsonc`,
      "--secrets-file",
      secrets,
    ]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  console.log(`
デモの入口を作りました。次の 2 つは今しか表示しません。

合言葉 (パスワード管理に保存する。ユーザー名は demo):
  ${phrase}

ファイアウォールの規則 (docs/operations.md の「PR のデモ」の手順で貼る):
  ${firewallRule(await edgeMark(phrase))}
`);
}

async function main(): Promise<void> {
  const [operation, number = ""] = process.argv.slice(2);
  if (operation === "setup") return setup();
  if (!/^[1-9]\d*$/.test(number))
    throw new Error("使い方: node scripts/demo.ts build|deploy <PR番号>");
  if (operation === "build") return build(Number(number));
  if (operation === "deploy") return deploy();
  throw new Error("build・deploy・setup のどれかを指定してください");
}

if (import.meta.main)
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
