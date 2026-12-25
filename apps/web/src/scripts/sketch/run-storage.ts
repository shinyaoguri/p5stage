/**
 * 受け取られるまでの版の置き場 (IndexedDB — #1228 / ADR 1228)。
 *
 * 設定と下書き (`storage/idb-store.ts`) とは**別の DB** にする。あちらにストアを足すと DB の版が
 * 上がり、前の版のまま開いているタブが新しいタブの読み込みを止める。
 *
 * - `lanes` … タブごとの列。編集元の版と中身を持つ
 * - `runs` … 列の中の版。キーは `[列, 順番]`
 */

import type { SketchFiles } from "@p5stage/shared";
import { openDB, type IDBPDatabase } from "idb";

import type { SavedGist } from "./sketch-saver";

export interface LaneRecord {
  readonly id: string;
  readonly sketchId: string;
  /** 先頭の版の編集元。 */
  readonly gist: SavedGist;
  readonly baseFiles: SketchFiles | null;
  /** 本人の次の実行か保存を待っているか (`RunLane.held`)。 */
  readonly held: boolean;
  readonly updatedAt: number;
}

export interface RunRecord {
  readonly seq: number;
  /** 保存の ID。 */
  readonly id: string;
  readonly files: SketchFiles;
  readonly ranAt: number;
}

export interface RunStorage {
  lanes(): Promise<readonly LaneRecord[]>;
  /** 列と、その版 (順番どおり)。無ければ null。 */
  read(
    laneId: string
  ): Promise<{ lane: LaneRecord; runs: readonly RunRecord[] } | null>;
  /** 列を書き直し、版を足し、受け取られた版を消す。全部が起きるか、何も起きない。 */
  write(
    lane: LaneRecord,
    added: readonly RunRecord[],
    removed: readonly number[]
  ): Promise<void>;
  /** 列を版ごと消す。 */
  remove(laneIds: readonly string[]): Promise<void>;
}

const DB_NAME = "p5stage-runs";
const DB_VERSION = 1;

/** その列の版すべて。配列は、どの数よりも後ろに並ぶ。 */
const runsOf = (laneId: string) => IDBKeyRange.bound([laneId], [laneId, []]);

export function openRunStorage(): RunStorage {
  let opened: Promise<IDBPDatabase> | null = null;
  const database = () => {
    if (opened === null) {
      opened = openDB(DB_NAME, DB_VERSION, {
        upgrade(db) {
          db.createObjectStore("lanes", { keyPath: "id" });
          db.createObjectStore("runs");
        },
      });
      // 失敗を持ち続けると、その後の読み書きがずっと同じ失敗になる (`idb-store.ts` と同じ)。
      opened.catch(() => {
        opened = null;
      });
    }
    return opened;
  };

  return {
    async lanes() {
      return (await (await database()).getAll("lanes")) as LaneRecord[];
    },
    async read(laneId) {
      const tx = (await database()).transaction(["lanes", "runs"]);
      const [lane, runs] = await Promise.all([
        tx.objectStore("lanes").get(laneId) as Promise<LaneRecord | undefined>,
        tx.objectStore("runs").getAll(runsOf(laneId)) as Promise<RunRecord[]>,
        tx.done,
      ]);
      return lane === undefined ? null : { lane, runs };
    },
    async write(lane, added, removed) {
      const tx = (await database()).transaction(
        ["lanes", "runs"],
        "readwrite",
        // 閉じる直前の実行も残るよう、書き込みがディスクに着くまで待つ。
        { durability: "strict" }
      );
      const runs = tx.objectStore("runs");
      await Promise.all([
        tx.objectStore("lanes").put(lane),
        ...added.map((run) => runs.put(run, [lane.id, run.seq])),
        ...removed.map((seq) => runs.delete([lane.id, seq])),
        tx.done,
      ]);
    },
    async remove(laneIds) {
      const tx = (await database()).transaction(["lanes", "runs"], "readwrite");
      await Promise.all([
        ...laneIds.flatMap((id) => [
          tx.objectStore("lanes").delete(id),
          tx.objectStore("runs").delete(runsOf(id)),
        ]),
        tx.done,
      ]);
    },
  };
}
