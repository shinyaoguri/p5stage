/**
 * cast の画面と、出力窓の中の受け側 (preview の `/receiver/`) のあいだの知らせ
 * (#1213・#1225 / ADR 0081 決定 4)。封筒はランナーのもの (`protocol.ts`) と同じ。
 *
 * 受け側は主の窓の作品と同じ使い捨てのオリジンにあり、送り主の文書のとなりで他者のコードが
 * 動いている。
 *
 * - 受け側 → cast は**表示の状態の言い換えだけ**で、操作の合図は持たせない
 * - cast → 受け側は面とマスクの並びだけ。受け側は送り主を確かめたうえで、値もここで読み直す。
 *   並びの正本は cast の画面にあり、受け側から読み戻さない
 */

import { parseOutputLayout, type OutputLayout } from "./cast-mapping";
import { unwrap } from "./protocol";

/**
 * 受け側を置く所。
 *
 * - `output` 出力窓の中
 * - `console` cast の操作画面の中 (合わせている間の見本)
 */
export const RECEIVER_PLACES = ["output", "console"] as const;
export type ReceiverPlace = (typeof RECEIVER_PLACES)[number];

/** 受け側の URL。 */
export function receiverUrl(runOrigin: string, place: ReceiverPlace): string {
  return new URL(`/receiver/?for=${place}`, runOrigin).href;
}

/**
 * 受け側が、自分の URL から置かれた所を読む。
 *
 * null なら、並びを送ることを知らない前の版の cast の画面が開いている (上演中に実行環境だけが
 * 新しくなるとこうなる)。並びを待たずに全体を映す。
 */
export function readReceiverPlace(search: string): ReceiverPlace | null {
  const value = new URLSearchParams(search).get("for");
  return RECEIVER_PLACES.find((place) => place === value) ?? null;
}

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

/** cast → 受け側: 映す並び。届くたびに置き換える。 */
export interface LayoutMessage {
  readonly type: "layout";
  readonly layout: OutputLayout;
}

/** cast からの並びを読む。知らない形・範囲の外・映せない四隅はすべて null。 */
export function parseLayoutMessage(value: unknown): OutputLayout | null {
  const message = unwrap(value) as { type?: unknown; layout?: unknown } | null;
  return message?.type === "layout" ? parseOutputLayout(message.layout) : null;
}
