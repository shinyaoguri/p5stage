/**
 * PR の変更を、マージ前に手元で触れるように立てる (#1242)。`npm run review -- <PR番号>`。
 *
 * PR の先端を確認専用の worktree に取り出し、デモモード (偽 GitHub。ADR 0053) で本体・実行環境・
 * 偽 GitHub を立てる。止めるのは Ctrl-C。使い方と、Dev で確かめる場合との分け方は
 * docs/development.md の「PR を手元で確かめる」。
 *
 * - worktree は本体の `.claude/worktrees/review` の 1 つだけで、使い回す。ここでは編集しない前提だが、
 *   変更が残っていれば上書きせずに止める
 * - D1・R2 は毎回空から作る。持ち越すと、前に見た PR の移行と重なって起動できないことがある (#864 と同じ)
 * - 開発サーバのポートは固定なので、使われていれば立てる前に止まる。Astro は黙って次の番号へ逃げ、
 *   実行環境や偽 GitHub とつながらない画面が開くため
 * - PR のコードを手元の権限で動かすので、fork からの PR は受け付けない
 *
 * Node で直接動かす (型注釈は実行時に落とされる)。
 */

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { resolvePersistDir } from "../e2e/reset-persist.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WEB_URL = "http://localhost:4321";
const READY_TIMEOUT_MS = 180_000;
const STOP_TIMEOUT_MS = 10_000;
/** 入れた依存の `package-lock.json` のハッシュ。node_modules ごと消えるので、入れ損ねると残らない。 */
const LOCK_STAMP = "node_modules/.review-lock";

/** 立てるサーバ。ポートは各アプリの設定と `.dev.vars.example` が決めている。 */
const SERVERS = [
  { name: "github", script: "dev:github", port: 8789 },
  { name: "preview", script: "dev:preview", port: 8788 },
  { name: "web", script: "dev", port: 4321 },
] as const;

export interface PullRequest {
  readonly title: string;
  readonly state: string;
  readonly headRefOid: string;
  readonly isCrossRepository: boolean;
}

/** 引数から PR 番号を読む。番号 1 つでなければ null。 */
export function parsePrNumber(args: readonly string[]): number | null {
  if (args.length !== 1 || !/^[1-9]\d*$/.test(args[0]!)) return null;
  return Number(args[0]);
}

/** 手元で動かしてよい PR か。だめなら理由を投げる。 */
export function assertTrusted(number: number, pr: PullRequest): void {
  if (pr.isCrossRepository) {
    throw new Error(
      `PR #${number} は fork からの PR なので立てません (他人のコードを手元の権限で動かさないため)`
    );
  }
}

const DEMO_KEYS = [
  "GITHUB_TEST_ORIGIN",
  "GITHUB_CLIENT_ID",
  "GITHUB_CLIENT_SECRET",
] as const;

/**
 * `apps/web/.dev.vars.example` を、デモモードの組が生きた形にする。
 *
 * 見本の OAuth App の行を外し、コメントで置いてあるデモモードの 3 行を生かす。見本の書き方が
 * 変わって 3 つそろわなければ投げる。黙って進むと、ログインが本物の GitHub へ向かう。
 */
export function demoVars(example: string): string {
  const keys = DEMO_KEYS.join("|");
  const lines = example
    .split("\n")
    .filter((line) => !new RegExp(`^(${keys})=`).test(line))
    .map((line) => line.replace(new RegExp(`^# ((${keys})=)`), "$1"));
  for (const key of DEMO_KEYS) {
    const count = lines.filter((line) => line.startsWith(`${key}=`)).length;
    if (count !== 1) {
      throw new Error(
        `apps/web/.dev.vars.example からデモモードの ${key} を 1 つに決められません (${count} 個)`
      );
    }
  }
  return lines.join("\n");
}

/** 端末の入力は渡さない。渡すと、移行を当てる前の wrangler の確認が答えを待って止まる。 */
function run(command: string, args: readonly string[], cwd: string): void {
  const result = spawnSync(command, args, {
    cwd,
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`失敗しました: ${command} ${args.join(" ")}`);
  }
}

function read(command: string, args: readonly string[], cwd: string): string {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`失敗しました: ${command} ${args.join(" ")}`);
  }
  return result.stdout.trim();
}

/** 確認専用の worktree の置き場。どの worktree から打っても、本体の下の同じ場所になる。 */
export function reviewDir(cwd: string): string {
  const main = read("git", ["worktree", "list", "--porcelain"], cwd)
    .split("\n")[0]!
    .replace(/^worktree /, "");
  return join(main, ".claude/worktrees/review");
}

/** 確認専用の worktree を `sha` に合わせる。無ければ作り、変更が残っていれば投げる。 */
export function prepareWorktree(cwd: string, dir: string, sha: string): void {
  if (!existsSync(dir)) {
    // `--lock` は worktree の自動の掃除から外すため。-f を 2 つ付けるのは、ディレクトリだけ
    // 消されて登録とロックが残っていても作り直せるようにするため (実体が無いので失うものは無い)。
    run(
      "git",
      ["worktree", "add", "-f", "-f", "--lock", "--detach", dir, sha],
      cwd
    );
    return;
  }
  // worktree でないディレクトリの中で git を打つと、外側の本体を操作してしまう。
  if (!existsSync(join(dir, ".git"))) {
    throw new Error(`${dir} が git の worktree ではないので使えません`);
  }
  const changes = read("git", ["status", "--porcelain"], dir);
  if (changes !== "") {
    throw new Error(
      `確認用の worktree に変更が残っているので切り替えません: ${dir}\n${changes}`
    );
  }
  run("git", ["checkout", "--detach", sha], dir);
}

const lockHash = (dir: string): string =>
  createHash("sha256")
    .update(readFileSync(join(dir, "package-lock.json")))
    .digest("hex");

/** 依存を入れ直すか。前に入れたときと `package-lock.json` が同じなら要らない。 */
export function needsInstall(dir: string): boolean {
  const stamp = join(dir, LOCK_STAMP);
  return (
    !existsSync(stamp) || readFileSync(stamp, "utf8").trim() !== lockHash(dir)
  );
}

function isListening(port: number, host: string): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect({ port, host });
    const finish = (listening: boolean) => {
      socket.destroy();
      done(listening);
    };
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

/** 使われているポート。IPv4 と IPv6 のどちらかで待ち受けていれば、使われているとみなす。 */
export async function busyPorts(ports: readonly number[]): Promise<number[]> {
  const busy = await Promise.all(
    ports.map(
      async (port) =>
        (await isListening(port, "127.0.0.1")) ||
        (await isListening(port, "::1"))
    )
  );
  return ports.filter((_, index) => busy[index]);
}

/** 設定とデータを PR の版から作り直す。 */
function prepareData(dir: string): void {
  const web = join(dir, "apps/web");
  const preview = join(dir, "apps/preview");
  writeFileSync(
    join(web, ".dev.vars"),
    demoVars(readFileSync(join(web, ".dev.vars.example"), "utf8"))
  );
  writeFileSync(
    join(preview, ".dev.vars"),
    readFileSync(join(preview, ".dev.vars.example"))
  );

  rmSync(resolvePersistDir(web, ".wrangler/state"), {
    recursive: true,
    force: true,
  });
  run(
    "npx",
    ["wrangler", "d1", "migrations", "apply", "p5stage", "--local"],
    web
  );
  run("npm", ["run", "seed:samples"], dir);
}

/** npm が起こす孫まで止められるよう、サーバごとにプロセスグループを分けて立てる。 */
function start(dir: string, name: string, script: string): ChildProcess {
  const child = spawn("npm", ["run", script], {
    cwd: dir,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    // エージェントから起こすと `astro dev` は常駐に変わってすぐ返るので、前面に保つ。
    env: { ...process.env, ASTRO_DEV_BACKGROUND: "0" },
  });
  for (const stream of [child.stdout!, child.stderr!]) {
    createInterface({ input: stream }).on("line", (line) =>
      console.log(`[${name}] ${line}`)
    );
  }
  return child;
}

/** グループへシグナルを送る。もう誰も居なければ false。 */
function signalGroup(child: ChildProcess, signal: NodeJS.Signals | 0): boolean {
  if (child.pid === undefined) return false;
  try {
    process.kill(-child.pid, signal);
    return true;
  } catch {
    return false;
  }
}

async function stopAll(children: readonly ChildProcess[]): Promise<void> {
  for (const child of children) signalGroup(child, "SIGTERM");
  const deadline = Date.now() + STOP_TIMEOUT_MS;
  while (children.some((child) => signalGroup(child, 0))) {
    if (Date.now() > deadline) {
      for (const child of children) signalGroup(child, "SIGKILL");
      return;
    }
    await sleep(100);
  }
}

/** 応答が返るまで待つ。中身は問わない (偽 GitHub は `/` を知らないと答える)。 */
async function waitForServer(port: number, signal: AbortSignal): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    try {
      await fetch(`http://localhost:${port}/`, { redirect: "manual", signal });
      return;
    } catch {
      await sleep(500);
    }
  }
  throw new Error(`ポート ${port} のサーバが応答しません`);
}

/** 3 つのサーバを立て、止められるか 1 つが落ちるまで動かす。 */
async function serve(dir: string, label: string): Promise<void> {
  const ended = new AbortController();
  let failure: Error | undefined;
  const end = (reason?: Error) => {
    if (ended.signal.aborted) return;
    failure = reason;
    ended.abort();
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => end());
  }

  const children = SERVERS.map(({ name, script }) => {
    const child = start(dir, name, script);
    child.once("error", end);
    child.once("exit", () => end(new Error(`${name} のサーバが落ちました`)));
    return child;
  });

  try {
    await Promise.all(
      SERVERS.map(({ port }) => waitForServer(port, ended.signal))
    );
    console.log(
      `\n${label}\n  ${WEB_URL} (ログインは偽の利用者 e2e-user になる)\n  止めるには Ctrl-C\n`
    );
    if (!ended.signal.aborted) {
      await new Promise((done) =>
        ended.signal.addEventListener("abort", done, { once: true })
      );
    }
  } catch (error) {
    if (!ended.signal.aborted) failure = error as Error;
  } finally {
    ended.abort();
    console.log("サーバを止めています");
    await stopAll(children);
  }
  if (failure) throw failure;
}

async function main(): Promise<void> {
  const number = parsePrNumber(process.argv.slice(2));
  if (number === null) {
    console.error("使い方: npm run review -- <PR番号>");
    process.exitCode = 1;
    return;
  }

  const busy = await busyPorts(SERVERS.map(({ port }) => port));
  if (busy.length > 0) {
    throw new Error(
      `ポート ${busy.join("・")} が使われています。動いている開発サーバを止めてから打ち直してください`
    );
  }

  const pr = JSON.parse(
    read(
      "gh",
      [
        "pr",
        "view",
        String(number),
        "--json",
        "title,state,headRefOid,isCrossRepository",
      ],
      ROOT
    )
  ) as PullRequest;
  assertTrusted(number, pr);
  const label = `PR #${number} ${pr.title} (${pr.state} / ${pr.headRefOid.slice(0, 7)})`;
  console.log(label);

  run("git", ["fetch", "origin", `pull/${number}/head`], ROOT);
  const dir = reviewDir(ROOT);
  prepareWorktree(ROOT, dir, pr.headRefOid);
  if (needsInstall(dir)) {
    run("./scripts/npm-ci.sh", [], dir);
    writeFileSync(join(dir, LOCK_STAMP), `${lockHash(dir)}\n`);
  }
  prepareData(dir);
  await serve(dir, label);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
