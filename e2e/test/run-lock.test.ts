/**
 * E2E のロックの判定 (#278)。
 *
 * 見るのは 3 つ — **別の worktree の生きた持ち主は待つ**こと、**死んだ持ち主・壊れた
 * 中身は取り直す**こと、**同じ worktree は通す**こと。1 つ目が壊れると固定ポートの
 * 取り合い (元の症状) に戻り、2 つ目が壊れると落ちた実行の残したロックで永遠に待ち、
 * 3 つ目が壊れると同じ worktree のサーバを使い回せなくなる。
 *
 * ファイルとプロセスには触れない。生死は関数で差し替える。
 */

import { describe, expect, it } from "vitest";

import {
  decideLock,
  describeHolder,
  formatLock,
  parseLock,
  shouldGuardE2eRun,
  type LockInfo,
} from "../run-lock";

const MAIN = "/Users/dev/p5stage";
const TASK_A = `${MAIN}/.claude/worktrees/task-a`;
const TASK_B = `${MAIN}/.claude/worktrees/task-b`;

const holder = (root: string, pid = 4242): LockInfo => ({
  root,
  pid,
  acquiredAt: 1_000_000,
});
const alive = () => true;
const dead = () => false;

describe("decideLock", () => {
  it("ロックが無ければ取る", () => {
    expect(decideLock(undefined, TASK_A, alive)).toEqual({ kind: "acquire" });
  });

  it("中身が読めなければ古いロックとして取り直す", () => {
    expect(decideLock(null, TASK_A, alive)).toEqual({ kind: "stale" });
  });

  it("持ち主が死んでいれば、別の worktree のものでも取り直す", () => {
    expect(decideLock(holder(TASK_B), TASK_A, dead)).toEqual({
      kind: "stale",
    });
  });

  it("別の worktree の生きた持ち主なら待つ", () => {
    const lock = holder(TASK_B);
    expect(decideLock(lock, TASK_A, alive)).toEqual({
      kind: "wait",
      holder: lock,
    });
  });

  it("入れ子の worktree と本体は別の持ち主として待つ", () => {
    // 本体の下に入れ子で置かれても、前方一致で同じとみなさない。
    expect(decideLock(holder(TASK_A), MAIN, alive).kind).toBe("wait");
    expect(decideLock(holder(MAIN), TASK_A, alive).kind).toBe("wait");
  });

  it("同じ worktree の生きた持ち主なら通す (末尾の / は区別しない)", () => {
    expect(decideLock(holder(TASK_A), `${TASK_A}/`, alive)).toEqual({
      kind: "own",
    });
  });

  it("生死は持ち主の PID で見る", () => {
    const seen: number[] = [];
    decideLock(holder(TASK_B, 777), TASK_A, (pid) => {
      seen.push(pid);
      return true;
    });
    expect(seen).toEqual([777]);
  });
});

describe("parseLock / formatLock", () => {
  it("書いた中身を読み戻せる", () => {
    const lock = holder(TASK_A);
    expect(parseLock(formatLock(lock))).toEqual(lock);
  });

  it.each([
    ["空", ""],
    ["JSON でない", "pid=1"],
    ["null", "null"],
    ["根が無い", JSON.stringify({ pid: 1, acquiredAt: 0 })],
    ["根が空", JSON.stringify({ root: "", pid: 1, acquiredAt: 0 })],
    ["PID が文字列", JSON.stringify({ root: MAIN, pid: "1", acquiredAt: 0 })],
    ["PID が小数", JSON.stringify({ root: MAIN, pid: 1.5, acquiredAt: 0 })],
    ["PID が 0", JSON.stringify({ root: MAIN, pid: 0, acquiredAt: 0 })],
    ["時刻が無い", JSON.stringify({ root: MAIN, pid: 1 })],
  ])("壊れた中身 (%s) は null", (_label, text) => {
    expect(parseLock(text)).toBeNull();
  });
});

describe("describeHolder", () => {
  it("持ち主の根・PID・何分前からかを言う", () => {
    const text = describeHolder(holder(TASK_B, 99), 1_000_000 + 5 * 60_000);
    expect(text).toContain(TASK_B);
    expect(text).toContain("pid 99");
    expect(text).toContain("5 分前から");
  });
});

describe("shouldGuardE2eRun (#477)", () => {
  it("手元では掛ける", () => {
    expect(shouldGuardE2eRun({})).toBe(true);
  });

  it("手元で CI=1 を付けても掛ける (付けると並行する worktree とぶつかっていた)", () => {
    expect(shouldGuardE2eRun({ CI: "1" })).toBe(true);
  });

  it("GitHub のホストする runner では外す", () => {
    expect(
      shouldGuardE2eRun({
        CI: "true",
        GITHUB_ACTIONS: "true",
        RUNNER_ENVIRONMENT: "github-hosted",
      })
    ).toBe(false);
  });

  it("GITHUB_ACTIONS だけでは外さない (手元の act・使い回す self-hosted runner)", () => {
    expect(shouldGuardE2eRun({ CI: "true", GITHUB_ACTIONS: "true" })).toBe(
      true
    );
    expect(
      shouldGuardE2eRun({
        GITHUB_ACTIONS: "true",
        RUNNER_ENVIRONMENT: "self-hosted",
      })
    ).toBe(true);
  });
});
