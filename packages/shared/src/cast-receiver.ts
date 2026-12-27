/**
 * cast の画面と、出力窓の中の受け側 (preview の `/receiver/`) のあいだの知らせ
 * (#1213・#1225 / ADR 0081 決定 4)。封筒はランナーのもの (`protocol.ts`) と同じ。
 *
 * 受け側は主の窓の作品と同じ使い捨てのオリジンにあり、送り主の文書のとなりで他者のコードが
 * 動いている。
 *
 * - 受け側 → cast は**表示の状態と測った値だけ**で、操作の合図は持たせない
 * - cast → 受け側は面とマスクの並びだけ。受け側は送り主を確かめたうえで、値もここで読み直す。
 *   並びの正本は cast の画面にあり、受け側から読み戻さない
 */

import type { Size } from "./cast-geometry";
import { parseOutputLayout, type OutputLayout } from "./cast-mapping";
import { parseVenueMesh, type VenueMesh } from "./cast-view";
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

/** 受け側が 1 秒ごとに測る値 (#1334)。環境チェックに出すだけで、映像には使わない。 */
export interface ReceiverMetrics {
  /** 1 秒あたりの描画の回数。作品と同じイベントループなので、作品が重いと下がる。 */
  readonly fps: number;
  /** 映している作品の canvas の画素。映していなければ null。 */
  readonly content: Size | null;
}

export type ReceiverMessage =
  | { readonly type: "receiver-state"; readonly state: ReceiverState }
  | { readonly type: "receiver-metrics"; readonly metrics: ReceiverMetrics };

/** 画面に出す値として受けられる上限。どの画面でもあり得ない桁を弾く。 */
const MAX_METRIC = 100_000;

function isMetric(value: unknown): value is number {
  return (
    Number.isInteger(value) &&
    (value as number) >= 0 &&
    (value as number) <= MAX_METRIC
  );
}

function parseMetrics(value: unknown): ReceiverMetrics | null {
  const { fps, content } = (value ?? {}) as {
    fps?: unknown;
    content?: unknown;
  };
  if (!isMetric(fps)) return null;
  if (content === null) return { fps, content };
  const { width, height } = (content ?? {}) as Partial<Size>;
  return isMetric(width) && isMetric(height)
    ? { fps, content: { width, height } }
    : null;
}

/** 受け側からの知らせを読む。知らない形はすべて null。 */
export function parseReceiverMessage(value: unknown): ReceiverMessage | null {
  const message = unwrap(value) as {
    type?: unknown;
    state?: unknown;
    metrics?: unknown;
  } | null;
  if (message?.type === "receiver-state") {
    const state = RECEIVER_STATES.find((known) => known === message.state);
    return state === undefined ? null : { type: "receiver-state", state };
  }
  if (message?.type === "receiver-metrics") {
    const metrics = parseMetrics(message.metrics);
    return metrics === null ? null : { type: "receiver-metrics", metrics };
  }
  return null;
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

/** cast → 受け側: 模型の三角形。重いので、並びとは別に、変わったときだけ送る。 */
export interface VenueMessage {
  readonly type: "venue";
  readonly mesh: VenueMesh;
}

export function parseVenueMessage(value: unknown): VenueMesh | null {
  const message = unwrap(value) as { type?: unknown; mesh?: unknown } | null;
  return message?.type === "venue" ? parseVenueMesh(message.mesh) : null;
}
