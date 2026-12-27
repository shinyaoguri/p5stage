/**
 * 書く過程の早送り (#1511) のバーの判断。DOM にも fetch にも触らない純ロジック。
 */

import type { TimelapseFrame, TimelapseSession } from "./timelapse";

/** バーの目盛り 1 つ。 */
export interface TimelapseStop {
  /** 入っている回 (並びの中の位置)。 */
  readonly session: number;
  readonly at: number;
  /** 見せる静止画。静止画の無い回 (作者にだけ並ぶ) は null。 */
  readonly frame: TimelapseFrame | null;
  /** 引っ込めた回。再生では飛ばす。 */
  readonly hidden: boolean;
}

/** 回の並びを目盛りにする。静止画の無い回も 1 つ置く (作者がそこにつまみを置けるように)。 */
export function timelapseStops(
  sessions: readonly TimelapseSession[]
): TimelapseStop[] {
  return sessions.flatMap(
    ({ at, frames, hidden = false }, session): TimelapseStop[] =>
      frames.length === 0
        ? [{ session, at, frame: null, hidden }]
        : frames.map((frame) => ({ session, at: frame.at, frame, hidden }))
  );
}

/** 再生で流す目盛り。 */
export function playable(stops: readonly TimelapseStop[]): TimelapseStop[] {
  return stops.filter((stop) => stop.frame !== null && !stop.hidden);
}

/** `from` 以後で、再生で流す最初の目盛りの位置。無ければ null。 */
export function nextPlayable(
  stops: readonly TimelapseStop[],
  from: number
): number | null {
  const index = stops.findIndex(
    (stop, at) => at >= from && stop.frame !== null && !stop.hidden
  );
  return index === -1 ? null : index;
}

/**
 * 1 コマの長さ (ミリ秒)。全体が 9 秒ほどに収まるようにし、短すぎも長すぎもしない。動きを減らす
 * 設定では、絵が立て続けに入れ替わらないよう 1 秒ずつ見せる。
 */
export function frameInterval(count: number, reducedMotion: boolean): number {
  if (reducedMotion) return 1000;
  return Math.round(Math.min(450, Math.max(125, 9000 / Math.max(1, count))));
}
