/**
 * E2E の固定ポートが他の worktree に取られていないかを、回す前に確かめる (#58)。
 *
 * E2E は固定ポート (`origins.ts`) を使い、手元は `reuseExistingServer` なので、
 * 別の worktree が E2E を回している最中に始めると**向こうのサーバをそのまま掴む**。
 * 向こうが終わってサーバが落ちた瞬間にこちらは一斉に `ECONNREFUSED` になり、
 * Playwright 側に残るものは wrangler dev が落ちたとき (#38) と見分けがつかない。
 *
 * 掴む前に持ち主を見て、**この worktree のものなら通し** (同じ worktree の
 * `test:e2e:ui` などを使い回す挙動は残す)、そうでなければ理由を出して止める。
 *
 * ただし inspector のポートは、この worktree のものでも**それだけが使われていれば止める**
 * (#1084)。使い回せるのは HTTP のサーバで、inspector だけを持つプロセス (開発サーバなど) が
 * 居ると、これから立てる `wrangler dev` が「Address already in use」で起動できない。
 *
 * 持ち主は `lsof` で引く。`lsof` が無い・引けないときは何もしない —
 * 確かめられないことを理由に E2E を止めない。
 *
 * 判定 (`classifyOwner` / `describeConflicts`) と `lsof` の出力の読み取り
 * (`parseListeners` / `parseCwds`) は副作用を持たず、`e2e/test/port-occupancy.test.ts` が見る。
 */

import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { E2E_PORTS } from "./origins";

/** 確かめる相手のポート。`role` はメッセージに出す呼び名。 */
export interface WatchedPort {
  readonly port: number;
  readonly role: string;
  /**
   * inspector のポートなら、それを開くサーバの HTTP のポート。こちらも使われていれば
   * サーバごと使い回すので、inspector が埋まっていてよい。
   */
  readonly inspectorOf?: number;
}

/** ポートを LISTEN しているプロセス。 */
export interface Listener {
  readonly port: number;
  readonly pid: number;
  readonly command: string;
}

/** 持ち主の cwd まで引いたもの。引けなかった cwd は null。 */
export interface Occupant extends Listener {
  readonly cwd: string | null;
}

/** ポートの持ち主が、この worktree から見て誰なのか。 */
export type Owner =
  /** この worktree のプロセス。使い回してよい。 */
  | { readonly kind: "own" }
  /** cwd が引けなかった。確かめられないので止めない。 */
  | { readonly kind: "unknown" }
  /** 別の作業ツリー (worktree・別の clone) のプロセス。 */
  | { readonly kind: "other-worktree"; readonly root: string }
  /** どの作業ツリーにも属さないプロセス。 */
  | { readonly kind: "outside"; readonly cwd: string };

/**
 * `lsof -F pcn` の出力から、見ているポートを LISTEN しているプロセスを取り出す。
 *
 * 出力は 1 行 1 項目で、先頭の 1 文字が項目の種類 — `p` (pid) と `c` (コマンド名) が
 * プロセスごとに 1 回、`n` (待ち受けの宛先) がソケットごとに出る。宛先は
 * `*:8790` / `127.0.0.1:8790` / `[::1]:8790` の形で、末尾がポート。
 *
 * 同じプロセスが IPv4 と IPv6 の両方で待つと `n` が 2 行出るので、1 つにまとめる。
 */
export function parseListeners(
  output: string,
  ports: readonly number[]
): Listener[] {
  const listeners: Listener[] = [];
  const seen = new Set<string>();
  let pid: number | undefined;
  let command = "";

  for (const line of output.split("\n")) {
    const value = line.slice(1);
    switch (line[0]) {
      case "p":
        pid = Number(value);
        command = "";
        break;
      case "c":
        command = value;
        break;
      case "n": {
        const port = Number(/:(\d+)$/.exec(value)?.[1]);
        if (pid === undefined || !Number.isInteger(pid)) break;
        if (!ports.includes(port)) break;
        const key = `${pid}:${port}`;
        if (seen.has(key)) break;
        seen.add(key);
        listeners.push({ port, pid, command });
        break;
      }
    }
  }

  return listeners;
}

/** `lsof -d cwd -F pn` の出力から、pid ごとの cwd を取り出す。 */
export function parseCwds(output: string): Map<number, string> {
  const cwds = new Map<number, string>();
  let pid: number | undefined;

  for (const line of output.split("\n")) {
    const value = line.slice(1);
    if (line[0] === "p") pid = Number(value);
    else if (line[0] === "n" && pid !== undefined && value !== "") {
      cwds.set(pid, value);
    }
  }

  return cwds;
}

/**
 * 持ち主の cwd から、この worktree のプロセスかどうかを決める。
 *
 * cwd から上へ辿り、**最初に当たった作業ツリーの根**で決める。`ownRoot` に当たれば
 * この worktree、先に別の `.git` に当たれば別の作業ツリー。
 *
 * 単に「`ownRoot` の下か」で比べないのは、**worktree が本体の下に入れ子で置かれる**ため
 * (`.claude/worktrees/<名前>/`)。本体から見ると、入れ子の worktree のサーバ
 * (cwd は `<本体>/.claude/worktrees/<名前>/apps/web`) も自分の下に居るように見えてしまう。
 *
 * `hasGitEntry` は「そのディレクトリに `.git` があるか」。本体ではディレクトリ、
 * worktree ではファイルなので、種類は問わない。
 */
export function classifyOwner(
  cwd: string | null,
  ownRoot: string,
  hasGitEntry: (dir: string) => boolean
): Owner {
  if (cwd === null) return { kind: "unknown" };

  const root = resolve(ownRoot);
  let dir = resolve(cwd);
  for (;;) {
    if (dir === root) return { kind: "own" };
    if (hasGitEntry(dir)) return { kind: "other-worktree", root: dir };
    const parent = dirname(dir);
    if (parent === dir) return { kind: "outside", cwd };
    dir = parent;
  }
}

/**
 * 止める理由を組み立てる。止めなくてよければ null。
 *
 * 止めるのは次の 2 つ。どちらも、持ち主が**分かった**ときだけ。
 *
 * - 持ち主がこの worktree の外
 * - 持ち主はこの worktree だが、inspector だけを使っていて、対応する HTTP のポートは空いている
 */
export function describeConflicts(
  occupants: readonly Occupant[],
  watched: readonly WatchedPort[],
  ownRoot: string,
  hasGitEntry: (dir: string) => boolean
): string | null {
  const occupied = new Set(occupants.map(({ port }) => port));
  const outside: Conflict[] = [];
  const inspectors: Conflict[] = [];

  for (const occupant of occupants) {
    const owner = classifyOwner(occupant.cwd, ownRoot, hasGitEntry);
    if (owner.kind === "unknown") continue;

    const watchedPort = watched.find(({ port }) => port === occupant.port);
    const port =
      watchedPort === undefined
        ? `${occupant.port}`
        : `${occupant.port} (${watchedPort.role})`;
    const holder = `[${occupant.command} / pid ${occupant.pid}]`;

    if (owner.kind === "own") {
      const http = watchedPort?.inspectorOf;
      if (http === undefined || occupied.has(http)) continue;
      inspectors.push({
        line: `  - ${port} ${holder} cwd: ${occupant.cwd}`,
        pid: occupant.pid,
      });
      continue;
    }

    const who =
      owner.kind === "other-worktree"
        ? `別の worktree (${owner.root}) のプロセス`
        : `作業ツリーの外 (cwd: ${owner.cwd}) のプロセス`;
    outside.push({
      line: `  - ${who}が ${port} を使っています ${holder}`,
      pid: occupant.pid,
    });
  }

  const messages: string[] = [];
  if (inspectors.length > 0) messages.push(describeInspectors(inspectors));
  if (outside.length > 0) messages.push(describeOutside(outside));
  return messages.length === 0 ? null : messages.join("\n\n");
}

/** 止める理由になった占有 1 件。`line` はメッセージに並べる行。 */
interface Conflict {
  readonly line: string;
  readonly pid: number;
}

/** 止める相手の一覧。同じプロセスが複数のポートを持っていても 1 回だけ挙げる。 */
const killCommand = (conflicts: readonly Conflict[]): string =>
  `kill ${[...new Set(conflicts.map(({ pid }) => pid))].join(" ")}`;

function describeInspectors(conflicts: readonly Conflict[]): string {
  return [
    "#1084: E2E の inspector のポートだけを、この worktree のプロセスが使っています。",
    "",
    ...conflicts.map(({ line }) => line),
    "",
    "対応する HTTP のポートは空いているので使い回せるサーバは無く、このまま回すと wrangler dev が",
    "「Address already in use」で起動できません。同じ worktree の別の E2E が起動中なら、サーバが",
    `立つのを待ってください。開発サーバなどなら、止めてから回し直してください: ${killCommand(conflicts)}`,
  ].join("\n");
}

function describeOutside(conflicts: readonly Conflict[]): string {
  return [
    "#58: E2E の固定ポートを、この worktree の外のプロセスが使っています。",
    "",
    ...conflicts.map(({ line }) => line),
    "",
    "このまま回すと向こうのサーバを掴んでしまい (reuseExistingServer)、向こうが落ちた瞬間に",
    "こちらが一斉に ECONNREFUSED で落ちます。向こうの E2E が終わるのを待つか、",
    `残ったままのプロセスなら止めてから回し直してください: ${killCommand(conflicts)}`,
  ].join("\n");
}

/** `lsof` 1 回の上限。開いているファイルが多い環境でも、E2E の開始を長くは待たせない。 */
const LSOF_TIMEOUT_MS = 5_000;

/**
 * `lsof` を呼んで標準出力を返す。呼べなかったら null。
 *
 * **終了コードは見ない。** 条件のどれか 1 つでも当たらないと (5 つのポートのうち
 * 1 つでも空いていると) 1 で終わるので、当たりの有無は出力で決める。
 */
function lsof(args: readonly string[]): string | null {
  const result = spawnSync("lsof", args, {
    encoding: "utf8",
    timeout: LSOF_TIMEOUT_MS,
  });
  // 無い (ENOENT)・時間切れ。
  if (result.error !== undefined) return null;
  return result.stdout;
}

/** 見ているポートを LISTEN しているプロセスを、cwd つきで引く。引けなければ null。 */
function findOccupants(ports: readonly number[]): Occupant[] | null {
  const listening = lsof([
    "-nP",
    ...ports.map((port) => `-iTCP:${port}`),
    "-sTCP:LISTEN",
    "-Fpcn",
  ]);
  if (listening === null) return null;

  const listeners = parseListeners(listening, ports);
  if (listeners.length === 0) return [];

  const pids = [...new Set(listeners.map(({ pid }) => pid))];
  const cwds = parseCwds(
    lsof(["-a", "-d", "cwd", "-p", pids.join(","), "-Fpn"]) ?? ""
  );
  return listeners.map((listener) => ({
    ...listener,
    cwd: cwds.get(listener.pid) ?? null,
  }));
}

/**
 * E2E の固定ポートが使えない状態なら、例外で止める (条件は `describeConflicts`)。
 *
 * `ownRoot` はこの worktree の根 (`playwright.config.ts` のある場所)。`lsof` が返す
 * cwd は実体のパスなので、シンボリックリンク越しに開いていても比べられるよう
 * こちらも実体へ直す。
 */
export function assertE2ePortsAvailable(ownRoot: string): void {
  const occupants = findOccupants(E2E_PORTS.map(({ port }) => port));
  if (occupants === null) return;

  const message = describeConflicts(
    occupants,
    E2E_PORTS,
    realpathSync.native(ownRoot),
    (dir) => existsSync(join(dir, ".git"))
  );
  if (message === null) return;

  const error = new Error(message);
  // 止めた理由は上の文面で尽きている。スタックは「どこが止めたか」(ここと config) だけを
  // 残し、config を読む側 (Playwright と Node の内部) の行は落とす。
  error.stack = error.stack
    ?.split("\n")
    .filter((line) => !/^\s+at .*(node_modules|node:internal)/.test(line))
    .join("\n");
  throw error;
}
