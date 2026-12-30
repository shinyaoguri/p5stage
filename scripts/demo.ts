/**
 * PR のデモ (#1607 / ADR 1607) を作って配る。
 *
 * - `node scripts/demo.ts build <PR番号>`: ビルドし、見本と実行環境を入れ、PR の接続先を書き入れる
 * - `node scripts/demo.ts deploy <PR番号>`: `build` の結果を PR の場所へ配る。CI が呼ぶ
 * - `node scripts/demo.ts setup`: 場所の Worker と入口を作る。持ち主が打つ
 *   (docs/operations.md の「PR のデモ」)
 *
 * Node で直接動かす (型注釈は実行時に落とされる)。
 */
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";

import {
  CALLBACK_PATH,
  LOGIN_HOST,
  LOGIN_PATH,
  PASS_COOKIE,
  edgeMark,
} from "../apps/demo-gate/src/pass.ts";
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
    `not http.request.uri.path in {"${LOGIN_PATH}" "${CALLBACK_PATH}"}`,
    'not (starts_with(http.host, "assets-") and starts_with(http.request.uri.path, "/a/"))',
  ].join(" and ");
}

/** 名前と戻り先を入れた、OAuth アプリの登録画面。 */
export const oauthAppUrl = `https://github.com/settings/applications/new?${new URLSearchParams(
  {
    "oauth_application[name]": "p5stage PR demo",
    "oauth_application[url]": "https://p5stage.org",
    "oauth_application[callback_url]": `https://${LOGIN_HOST}${CALLBACK_PATH}`,
  }
)}`;

/** 貼った値を受け取る。画面には長さだけを出す。空か短すぎれば聞き直す。 */
async function ask(label: string, minimum: number): Promise<string> {
  for (;;) {
    process.stdout.write(`${label} を貼って Enter (画面には出ません): `);
    const reader = createInterface({
      input: process.stdin,
      output: new Writable({ write: (_chunk, _encoding, done) => done() }),
      terminal: true,
    });
    const answer = (
      await reader.question("").finally(() => reader.close())
    ).trim();
    if (answer.length >= minimum && !/\s/.test(answer)) {
      console.log(`受け取りました (${answer.length} 文字)`);
      return answer;
    }
    console.log("値が入っていないか、短すぎます。もう一度貼ってください");
  }
}

/** 場所を全部作ってから入口を作る。入口は、つなぐ先の Worker が無いと作れない。 */
async function setup(): Promise<void> {
  console.log(`デモ専用の OAuth アプリを作ります。次を開いて「Register application」を押してください。
次の画面に Client ID が出ます。Client secret は「Generate a new client secret」を押すと 1 度だけ出ます。

  ${oauthAppUrl}
`);
  const clientId = await ask("Client ID", 16);
  const clientSecret = await ask("Client secret", 30);

  await build(DEMO_SLOTS);
  for (let slot = 0; slot < DEMO_SLOTS; slot++) {
    configure(DEMO_SLOTS + slot);
    deploy();
  }

  const work = mkdtempSync(join(tmpdir(), "p5stage-demo-"));
  try {
    const secrets = join(work, "secrets.json");
    writeFileSync(
      secrets,
      JSON.stringify({
        GITHUB_CLIENT_ID: clientId,
        GITHUB_CLIENT_SECRET: clientSecret,
      }),
      {
        mode: 0o600,
      }
    );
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
デモの入口を作りました。次は、このファイアウォールの規則を貼ります (docs/operations.md の「PR のデモ」)。
https://dash.cloudflare.com/?to=/:account/:zone/security/security-rules で Create rule → Custom rules を選び、
「Expression Preview」の横の「Edit expression」を押すと、貼る欄が出ます:

  ${firewallRule(await edgeMark(clientSecret))}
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
