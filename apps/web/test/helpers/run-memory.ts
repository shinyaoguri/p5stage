/** 端末に残す列 (`run-storage.ts`) のメモリ上の代わり。複数のタブが同じ 1 つを見る。 */

import type {
  LaneRecord,
  RunRecord,
  RunStorage,
} from "../../src/scripts/sketch/run-storage";
import type { LockManagerLike } from "../../src/scripts/draft/draft-lock";

export function memoryRunStorage() {
  const lanes = new Map<string, LaneRecord>();
  const runs = new Map<string, Map<number, RunRecord>>();
  const control = {
    /** 書き込みを断る (容量が足りない)。 */
    full: false,
    writes: 0,
  };
  const storage: RunStorage = {
    lanes: async () => structuredClone([...lanes.values()]),
    read: async (id) => {
      const lane = lanes.get(id);
      if (lane === undefined) return null;
      const list = [...(runs.get(id)?.values() ?? [])];
      return structuredClone({
        lane,
        runs: list.sort((a, b) => a.seq - b.seq),
      });
    },
    write: async (lane, added, removed) => {
      if (control.full) throw new DOMException("full", "QuotaExceededError");
      control.writes += 1;
      lanes.set(lane.id, structuredClone(lane));
      const own = runs.get(lane.id) ?? new Map<number, RunRecord>();
      for (const run of added) own.set(run.seq, structuredClone(run));
      for (const seq of removed) own.delete(seq);
      runs.set(lane.id, own);
    },
    remove: async (ids) => {
      for (const id of ids) {
        lanes.delete(id);
        runs.delete(id);
      }
    },
  };
  return { storage, control, lanes, runs };
}

/** Web Locks の代わり。`crash` は、握ったまま落ちたタブのロックをブラウザが放すのに当たる。 */
export function memoryLocks() {
  const held = new Map<string, object>();
  const tab = () => {
    const owner = {};
    const manager: LockManagerLike = {
      request: async (name, _options, callback) => {
        if (held.has(name)) return callback(null);
        held.set(name, owner);
        await callback({ name });
        if (held.get(name) === owner) held.delete(name);
      },
      query: async () => ({
        held: [...held.keys()].map((name) => ({ name })),
      }),
    };
    return {
      manager,
      crash() {
        for (const [name, by] of held) if (by === owner) held.delete(name);
      },
    };
  };
  return { tab };
}
