/**
 * 受け取られるまでの版の列 (#1228 / ADR 1228)。
 *
 * 変更のある実行と明示の保存を、実行した順に並べる。列そのものは配列で、ここには足し方の
 * 決まり (同じ中身をまとめる・上限) だけを置く。送るのは `SketchSaver`、端末に残すのは
 * `RunJournal`。
 */

import type { SketchFiles } from "@p5stage/shared";

import { sameSketchFiles } from "./same-files";

export interface QueuedRun {
  /** 保存の ID。送り直しても同じ値を送るので、サーバーは 2 度目を受け取り済みと分かる。 */
  readonly id: string;
  readonly files: SketchFiles;
  /** 実行した (保存を押した) 時刻。 */
  readonly ranAt: number;
  /** 作者の明示の保存か。Gist へ後から送る作品で、間隔を待たずに送ってもらう (#1017)。 */
  readonly explicit: boolean;
}

/** 1 つのタブが持つ版の数の上限。5 秒おきの実行 1 時間分。 */
export const MAX_QUEUED_RUNS = 720;

/** 1 つのタブが持つ中身の大きさの上限 (文字数で数える)。 */
export const MAX_QUEUED_SIZE = 50_000_000;

const sizeOf = (files: SketchFiles): number =>
  Object.entries(files).reduce(
    (total, [name, content]) => total + name.length + content.length,
    0
  );

/**
 * 列の後ろに足す。`sendingId` はいま送っている版 (列の先頭) の ID で、これは動かさない。
 *
 * - 最後の版と同じ中身なら足さない。A → B → A は 3 つとも残す
 * - 上限を超えるなら、最後の版を置き換える。途中の版は欠けるが、最新の中身は必ず残る
 */
export function enqueueRun(
  queue: readonly QueuedRun[],
  run: QueuedRun,
  sendingId: string | null = null
): readonly QueuedRun[] {
  const last = queue.at(-1);
  if (last === undefined) return [run];
  if (sameSketchFiles(last.files, run.files)) {
    return run.explicit && !last.explicit && last.id !== sendingId
      ? [...queue.slice(0, -1), { ...last, explicit: true }]
      : queue;
  }
  const full =
    queue.length >= MAX_QUEUED_RUNS ||
    queue.reduce((total, { files }) => total + sizeOf(files), 0) +
      sizeOf(run.files) >
      MAX_QUEUED_SIZE;
  return full && last.id !== sendingId
    ? [
        ...queue.slice(0, -1),
        { ...run, explicit: run.explicit || last.explicit },
      ]
    : [...queue, run];
}
