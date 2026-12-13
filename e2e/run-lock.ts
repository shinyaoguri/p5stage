/**
 * E2E を回している worktree を 1 つに絞るロック (#278)。
 *
 * E2E は固定ポート (`origins.ts`) でサーバを立てる。ポートの持ち主を見る検査
 * (`port-occupancy.ts`、#58) は**回し始める時点**で確かめるが、サーバがポートを
 * listen するのはビルド・マイグレーション・種まきの後 (十数秒後)。その窓に別の
 * worktree が始めるとポートはまだ空いて見え、両方が同じポートでサーバを立てて
 * 片方が落ちる。
 *
 * そこで、**回し始めてから終わるまで**リポジトリ共通の場所 (`git rev-parse
 * --git-common-dir` の配下) にロックを持つ。中身は持ち主の worktree の根と PID。
 *
 * - 後から来た別の worktree は、空くまで待つ (上限付き。越えたら持ち主を示して止める)。
 *   並行するセッションが多いので、止めるより待つ方が手戻りが無い
 * - 持ち主のプロセスが死んでいれば、古いロックとして取り直す
 * - 同じ worktree のロックは通す (`test:e2e:ui` を開いたまま回すなど、サーバを
 *   使い回す今の挙動を残す)。このときは取らず、手放しもしない
 *
 * ポートの検査はロックの外で起きたサーバ (手で立てた `npm run dev` など) を
 * 見分けるために残す。
 *
 * 判定 (`decideLock`) と中身の読み書き (`parseLock` / `formatLock`) は副作用を持たず、
 * `e2e/test/run-lock.test.ts` が見る。
 */

import { spawnSync } from "node:child_process";
import {
  closeSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

/** ロックの中身。 */
export interface LockInfo {
  /** 持ち主の worktree の根 (実体のパス)。 */
  readonly root: string;
  /** 持ち主の Playwright のプロセス。 */
  readonly pid: number;
  /** 取った時刻 (ミリ秒)。待たせるときのメッセージに出す。 */
  readonly acquiredAt: number;
}

/** ロックを前にして、どうするか。 */
export type LockDecision =
  /** 誰も持っていない。取る。 */
  | { readonly kind: "acquire" }
  /** 同じ worktree が持っている。取らずに通す。 */
  | { readonly kind: "own" }
  /** 持ち主が死んでいる (か、中身が読めない)。消して取り直す。 */
  | { readonly kind: "stale" }
  /** 別の worktree の生きたプロセスが持っている。空くまで待つ。 */
  | { readonly kind: "wait"; readonly holder: LockInfo };

/** ロックファイルの中身を読む。形が違えば null (古いロックとして扱う)。 */
export function parseLock(text: string): LockInfo | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { root, pid, acquiredAt } = value as Record<string, unknown>;
  if (
    typeof root !== "string" ||
    root === "" ||
    typeof pid !== "number" ||
    !Number.isInteger(pid) ||
    pid <= 0 ||
    typeof acquiredAt !== "number"
  ) {
    return null;
  }
  return { root, pid, acquiredAt };
}

export function formatLock(info: LockInfo): string {
  return `${JSON.stringify(info)}\n`;
}

/**
 * ロックの今の中身 (`existing`) から、どうするかを決める。
 *
 * `existing` は、ファイルが無ければ `undefined`、あるが読めなければ `null`。
 */
export function decideLock(
  existing: LockInfo | null | undefined,
  ownRoot: string,
  isAlive: (pid: number) => boolean
): LockDecision {
  if (existing === undefined) return { kind: "acquire" };
  if (existing === null) return { kind: "stale" };
  if (!isAlive(existing.pid)) return { kind: "stale" };
  if (resolve(existing.root) === resolve(ownRoot)) return { kind: "own" };
  return { kind: "wait", holder: existing };
}

/** 待たせるときに出す文。 */
export function describeHolder(holder: LockInfo, now: number): string {
  const minutes = Math.max(0, Math.round((now - holder.acquiredAt) / 60_000));
  return `別の worktree (${holder.root}) が E2E を回しています [pid ${holder.pid} / ${minutes} 分前から]`;
}

/** 待つ上限。E2E 全体を 1 回回しきる長さに余裕を持たせる。 */
export const LOCK_WAIT_MS = 30 * 60_000;

/**
 * worktree 間のロック (#278) とポートの検査 (#58) を掛けるか。
 *
 * 外すのは GitHub がホストする Actions の runner の上だけ。使い捨てで、ポートを取り合う
 * 相手が居ない。`CI` では見分けない (#477): 手元でも気軽に付ける (サーバの使い回しを
 * 止めたいとき・他の道具の非対話モードの合図) ので、それで外すと並行する worktree の
 * E2E とぶつかる。`GITHUB_ACTIONS` だけでも足りない — 手元で workflow を動かす `act` や
 * 使い回す self-hosted runner も立てる。`RUNNER_ENVIRONMENT` は GitHub のホストする
 * runner でだけ `github-hosted` になる。
 */
export function shouldGuardE2eRun(
  env: Readonly<Record<string, string | undefined>>
): boolean {
  const onHostedRunner =
    env.GITHUB_ACTIONS === "true" && env.RUNNER_ENVIRONMENT === "github-hosted";
  return !onHostedRunner;
}
/** 空いたかを見に行く間隔。 */
const LOCK_POLL_MS = 2_000;
/** ロックファイルの名前。git の共通ディレクトリ (全 worktree で 1 つ) に置く。 */
const LOCK_FILE = "p5stage-e2e.lock";

/** そのプロセスが生きているか。権限が無くて送れないのは「生きている」。 */
function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** ロックの置き場。git が無い・引けないときは null (ロックせずに回す)。 */
function lockPath(ownRoot: string): string | null {
  const result = spawnSync("git", ["rev-parse", "--git-common-dir"], {
    cwd: ownRoot,
    encoding: "utf8",
  });
  if (result.error !== undefined || result.status !== 0) return null;
  const dir = result.stdout.trim();
  if (dir === "") return null;
  return join(isAbsolute(dir) ? dir : resolve(ownRoot, dir), LOCK_FILE);
}

/** ファイルが無ければ `undefined`、読めなければ `null`。 */
function readLock(path: string): LockInfo | null | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    return null;
  }
  return parseLock(text);
}

/** 無ければ作って書く (`wx` で、同時に作ろうとした相手とは片方だけが勝つ)。 */
function tryCreate(path: string, info: LockInfo): boolean {
  let fd: number;
  try {
    fd = openSync(path, "wx");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
  try {
    writeSync(fd, formatLock(info));
  } finally {
    closeSync(fd);
  }
  return true;
}

/** 設定の読み込みは同期なので、待ちも同期で行う。 */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** 自分が持っているロックだけを消す。 */
function releaseE2eLock(path: string, pid: number): void {
  const current = readLock(path);
  if (current === undefined || current === null || current.pid !== pid) return;
  try {
    unlinkSync(path);
  } catch {
    // もう無い。
  }
}

/**
 * E2E のロックを取る。取れたら、このプロセスが終わるときに手放す。
 *
 * 別の worktree が持っていれば空くまで待ち、`LOCK_WAIT_MS` を越えたら例外で止める。
 * git が無いなど、置き場が決まらないときは何もしない (確かめられないことを理由に
 * E2E を止めない — ポートの検査と同じ作法)。
 *
 * `ownRoot` は実体のパスで渡す (ロックに書き、相手の根と比べる)。
 *
 * 返すのは、**この実行がロックの持ち主か** (#864)。同じ worktree の別の実行が持っていて
 * 取らずに通したときだけ false。置き場が決まらずロックしないときは、確かめようが無いので
 * true (持ち主として振る舞う)。E2E の状態をまっさらにしてよいかの判定に使う
 * (`playwright.config.ts` の `RESET_PERSIST`)。
 */
export function acquireE2eLock(ownRoot: string): boolean {
  const path = lockPath(ownRoot);
  if (path === null) return true;

  const deadline = Date.now() + LOCK_WAIT_MS;
  let announced = false;
  for (;;) {
    const existing = readLock(path);
    const decision = decideLock(existing, ownRoot, isProcessAlive);
    switch (decision.kind) {
      case "own":
        // 設定を同じプロセスで読み直したとき (UI モードなど) は、自分が持っている。
        return existing?.pid === process.pid;
      case "stale":
        try {
          unlinkSync(path);
        } catch {
          // 同時に気付いた相手が先に消した。次の周回で取りに行く。
        }
        continue;
      case "acquire": {
        const info: LockInfo = {
          root: ownRoot,
          pid: process.pid,
          acquiredAt: Date.now(),
        };
        if (!tryCreate(path, info)) continue;
        process.once("exit", () => releaseE2eLock(path, info.pid));
        return true;
      }
      case "wait": {
        const message = describeHolder(decision.holder, Date.now());
        if (Date.now() >= deadline) {
          throw new Error(
            [
              `#278: ${LOCK_WAIT_MS / 60_000} 分待っても E2E のロックが空きません。`,
              "",
              `  - ${message}`,
              "",
              "向こうの E2E が終わるのを待ってから回し直してください。止まったまま残っている",
              `なら、そのプロセスを止めるか、ロックを消してください: ${path}`,
            ].join("\n")
          );
        }
        if (!announced) {
          console.log(
            `${message}。終わるまで待ちます (最長 ${LOCK_WAIT_MS / 60_000} 分)`
          );
          announced = true;
        }
        sleepSync(LOCK_POLL_MS);
        continue;
      }
    }
  }
}
