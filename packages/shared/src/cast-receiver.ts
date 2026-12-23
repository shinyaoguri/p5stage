/**
 * cast の出力窓の中の受け側 (preview の `/receiver/`) が、cast の画面へ送る知らせ
 * (#1213 / ADR 0081 決定 4)。
 *
 * 受け側は主の窓の作品と同じ使い捨てのオリジンにあり、送り主の文書のとなりで他者のコードが
 * 動いている。cast が受けてよいのは**表示の状態の言い換えだけ**で、操作の合図は持たせない。
 * 封筒はランナーのもの (`protocol.ts`) と同じ。
 */

import { unwrap } from "./protocol";

/** 受け側のパス。 */
export const RECEIVER_PATH = "/receiver/";

/**
 * 受け側の表示の状態。
 *
 * - `waiting` 映す canvas がまだ無い (読み込み中・canvas を作らない作品)
 * - `showing` 映している
 * - `blocked` canvas はあるが読めない (CORS の無い画像などで汚れている)
 * - `failed` 出力窓で WebGL を使えない
 */
export const RECEIVER_STATES = [
  "waiting",
  "showing",
  "blocked",
  "failed",
] as const;
export type ReceiverState = (typeof RECEIVER_STATES)[number];

export interface ReceiverMessage {
  readonly type: "receiver-state";
  readonly state: ReceiverState;
}

/** 受け側からの知らせを読む。知らない形はすべて null。 */
export function parseReceiverMessage(value: unknown): ReceiverMessage | null {
  const message = unwrap(value) as { type?: unknown; state?: unknown } | null;
  if (message === null || message.type !== "receiver-state") return null;
  const state = RECEIVER_STATES.find((known) => known === message.state);
  return state === undefined ? null : { type: "receiver-state", state };
}
