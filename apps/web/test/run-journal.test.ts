/**
 * 受け取られるまでの版を端末に残す側 (#1228 / ADR 1228)。
 *
 * 送る側と合わせた通し (通信断・再読み込み・2 つのタブ) は `save-run-order.test.ts` が見る。
 */

import { describe, expect, it, vi } from "vitest";

import { DraftLock, heldDraftKeys } from "../src/scripts/draft/draft-lock";
import { RunJournal, type RunLane } from "../src/scripts/sketch/run-journal";
import type { QueuedRun } from "../src/scripts/sketch/run-queue";

import { memoryLocks, memoryRunStorage } from "./helpers/run-memory";

const DAY = 24 * 60 * 60 * 1000;
const SKETCH = "SKETCH0000000000";

const run = (code: string): QueuedRun => ({
  id: `id-${code}`,
  files: { "sketch.js": code },
  ranAt: 1,
  explicit: false,
});
const lane = (
  codes: string[],
  revision = "r0",
  sketchId = SKETCH
): RunLane => ({
  sketchId,
  gist: { id: "gist", url: "https://gist.github.com/u/gist", revision },
  baseFiles: { "sketch.js": revision },
  runs: codes.map(run),
  held: false,
});
const idle = () => new Promise((resolve) => setTimeout(resolve, 0));

function device() {
  const memory = memoryRunStorage();
  const locks = memoryLocks();
  const open = () => {
    const { manager, crash } = locks.tab();
    const writable = vi.fn<(writable: boolean) => void>();
    const journal = new RunJournal({
      storage: memory.storage,
      createLock: () => new DraftLock(manager),
      heldKeys: () => heldDraftKeys(manager),
      onWritable: writable,
    });
    return { journal, crash, writable };
  };
  return { ...memory, open };
}

describe("RunJournal", () => {
  it("落ちたタブの列を、順番と編集元のまま次のタブが引き継ぐ", async () => {
    const { open } = device();
    const first = open();
    first.journal.record(lane(["A", "B", "C"]));
    await idle();
    // 先頭が受け取られ、編集元が進んだ。
    first.journal.record(lane(["B", "C", "D"], "r1"));
    await idle();
    first.crash();

    expect(await open().journal.claim(SKETCH)).toEqual(
      lane(["B", "C", "D"], "r1")
    );
  });

  it("使っているタブの列と、別の作品の列は引き継がない", async () => {
    const { open } = device();
    const first = open();
    first.journal.record(lane(["A"]));
    await idle();
    const second = open();
    expect(await second.journal.claim(SKETCH)).toBeNull();
    first.crash();
    expect(await second.journal.claim("OTHER00000000000")).toBeNull();
    expect(await second.journal.claim(SKETCH)).not.toBeNull();
    // 引き継いだ列は、今度はこのタブが使っている。
    expect(await open().journal.claim(SKETCH)).toBeNull();
  });

  it("受け取られたら消え、送るものが無い間は何も書かない", async () => {
    const { open, control, lanes, runs } = device();
    const { journal } = open();
    journal.record(null);
    await idle();
    expect(control.writes).toBe(0);
    journal.record(lane(["A"]));
    await idle();
    journal.record(null);
    await idle();
    expect(lanes.size).toBe(0);
    expect(runs.size).toBe(0);
  });

  it("書けないときは知らせ、書けるようになったら抜けた分も書く", async () => {
    const { open, control } = device();
    const first = open();
    control.full = true;
    first.journal.record(lane(["A"]));
    await idle();
    expect(first.writable).toHaveBeenLastCalledWith(false);
    control.full = false;
    first.journal.record(lane(["A", "B"]));
    await idle();
    expect(first.writable).toHaveBeenLastCalledWith(true);
    first.crash();
    expect((await open().journal.claim(SKETCH))?.runs).toEqual([
      run("A"),
      run("B"),
    ]);
  });

  it("手を放した列は残り、次に開いたタブが引き継ぐ", async () => {
    const { open } = device();
    const { journal } = open();
    journal.record(lane(["A"]));
    journal.leave();
    journal.record(lane(["X"], "r0", "OTHER00000000000"));
    await idle();
    expect((await open().journal.claim(SKETCH))?.runs).toEqual([run("A")]);
  });

  it("作品を消したら、その作品の列だけを消す", async () => {
    const { open, lanes } = device();
    const [first, second, other] = [open(), open(), open()];
    first.journal.record(lane(["A"]));
    second.journal.record(lane(["B"]));
    other.journal.record(lane(["C"], "r0", "OTHER00000000000"));
    await idle();
    await first.journal.discard(SKETCH);
    expect([...lanes.values()].map(({ sketchId }) => sketchId)).toEqual([
      "OTHER00000000000",
    ]);
  });

  it("30 日を過ぎた列を、使っているタブの分を除いて片付ける", async () => {
    const { open, lanes } = device();
    const [gone, using] = [open(), open()];
    gone.journal.record(lane(["A"]));
    using.journal.record(lane(["B"]));
    await idle();
    gone.crash();
    await open().journal.cleanup(Date.now() + 30 * DAY - 1000);
    expect(lanes.size).toBe(2);
    await open().journal.cleanup(Date.now() + 30 * DAY + 1000);
    expect(lanes.size).toBe(1);
    using.crash();
    expect((await open().journal.claim(SKETCH))?.runs).toEqual([run("B")]);
  });

  it("置き場を読めない環境では、列は無いものとして開く", async () => {
    const { storage } = memoryRunStorage();
    const journal = new RunJournal({
      storage: { ...storage, lanes: () => Promise.reject(new Error("無効")) },
      createLock: () => new DraftLock(null),
      heldKeys: async () => new Set(),
    });
    expect(await journal.claim(SKETCH)).toBeNull();
    await expect(journal.discard(SKETCH)).resolves.toBeUndefined();
    await expect(journal.cleanup()).resolves.toBeUndefined();
  });

  it("bfcache にいる間に別のタブが引き継いだら、戻ったときに新しい列へ書き直す", async () => {
    const { open, lanes } = device();
    const { journal } = open();
    const target = new EventTarget();
    journal.followPageLifecycle(target as unknown as Window);
    const move = (type: string) =>
      target.dispatchEvent(Object.assign(new Event(type), { persisted: true }));
    journal.record(lane(["A"]));
    await idle();
    move("pagehide");
    await idle();
    expect((await open().journal.claim(SKETCH))?.runs).toEqual([run("A")]);
    move("pageshow");
    await idle();
    expect(lanes.size).toBe(2);
  });
});
