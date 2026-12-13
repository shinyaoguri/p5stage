/**
 * 研究用の統計の送る側の判定 (#825 / ADR 0126 決定 3・5・8)。
 *
 * 作品ページが受け口 (`apps/stats`) へ送るかどうかを決める純ロジック。DOM・env には触らない
 * (値は呼び出し側が渡す)。ここで決めること:
 *
 * - **送り先を出すか (サーバ)**: 一般公開の作品で、プライバシーポリシーの版が `null` でなく、
 *   受け口のオリジンが正しく設定されているときだけ (`researchStatsEndpoint`)。出さなければ
 *   ページは送り先を知らず、CSP の `connect-src` にも足さない
 * - **送ってよいか (ブラウザ)**: 端末内の停止の印・Global Privacy Control / DNT・保存不可の
 *   どれかに当たれば送らない (`researchStatsAllowed`)。分からないときは送らない側へ倒す
 *
 * 端末ごとの識別子は発行しない。端末に残すのは停止の印 1 つだけで、それを書くのは停止の
 * 設定 (#827)。ここは読むだけ。
 */

import { STATS_EVENT_PATH } from "@p5stage/shared";

import type { Visibility } from "../sketches/sketch";

/** 端末内の停止の印のキー (localStorage)。値が `STATS_OPT_OUT_VALUE` なら停止。 */
export const STATS_OPT_OUT_STORAGE_KEY = "p5stage:stats-opt-out";
export const STATS_OPT_OUT_VALUE = "1";

/** 保存できるかを確かめるために一瞬だけ書くキー。書いてすぐ消す。 */
const STORAGE_PROBE_KEY = "p5stage:stats-probe";

/** 作品が前面で連続して動いていなければならない長さ (ADR 0126 決定 5)。 */
export const STATS_VIEW_DWELL_MS = 5_000;

/**
 * 受け口のオリジンを正規化する。空・URL として読めない・http(s) でない・本体と同じオリジンなら
 * `null` (送らない)。本体と同じなら、受け口ではなく本体の自分の口へ送ることになるので断る。
 */
export function researchStatsOrigin(
  raw: string | undefined,
  webOrigin: string
): string | null {
  const value = raw?.trim() ?? "";
  if (value === "") return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.origin === webOrigin) return null;
  return url.origin;
}

/**
 * 作品ページに渡す送り先 (受け口の URL)。送らない作品・設定では `null`。
 *
 * - 一般公開の作品だけ (限定公開は送らない — ADR 0126 決定 5)
 * - プライバシーポリシーの版が `null` の間は送らない (決定 8)
 */
export function researchStatsEndpoint(input: {
  visibility: Visibility;
  privacyVersion: string | null;
  statsOrigin: string | null;
}): string | null {
  if (input.visibility !== "public") return null;
  if (input.privacyVersion === null) return null;
  if (input.statsOrigin === null) return null;
  return new URL(STATS_EVENT_PATH, input.statsOrigin).href;
}

/** 端末内の保存の状態。保存できなければ停止の意思を覚えられないので送らない。 */
export type StatsStorageState =
  | { readonly kind: "unavailable" }
  | { readonly kind: "available"; readonly optedOut: boolean };

/** localStorage のうち、ここで使う形。 */
export interface StatsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * 保存の状態を読む。読み書きのどこかで投げる・書いた値が読めないなら「保存できない」。
 * `open` は storage を取り出す関数 (`window.localStorage` の参照そのものが投げる環境がある)。
 */
export function readStatsStorage(
  open: () => StatsStorage | null | undefined
): StatsStorageState {
  try {
    const storage = open();
    if (!storage) return { kind: "unavailable" };
    storage.setItem(STORAGE_PROBE_KEY, "1");
    const written = storage.getItem(STORAGE_PROBE_KEY);
    storage.removeItem(STORAGE_PROBE_KEY);
    if (written !== "1") return { kind: "unavailable" };
    return {
      kind: "available",
      optedOut:
        storage.getItem(STATS_OPT_OUT_STORAGE_KEY) === STATS_OPT_OUT_VALUE,
    };
  } catch {
    return { kind: "unavailable" };
  }
}

/** DNT の値が「追跡しないで」を表すか。古いブラウザの `"yes"` も受ける。 */
function isDoNotTrack(value: unknown): boolean {
  return value === "1" || value === "yes" || value === 1;
}

/** ブラウザから読んだ、送るかどうかに関わる信号。 */
export interface StatsSignals {
  /** `navigator.globalPrivacyControl`。 */
  readonly globalPrivacyControl: unknown;
  /** `navigator.doNotTrack`・`window.doNotTrack` など、DNT を表しうる値の並び。 */
  readonly doNotTrack: readonly unknown[];
  readonly storage: StatsStorageState;
}

/**
 * 送ってよいか。GPC / DNT は停止とみなし、保存できない環境と停止の印がある端末では送らない
 * (ADR 0126 決定 3)。
 */
export function researchStatsAllowed(signals: StatsSignals): boolean {
  if (signals.globalPrivacyControl === true) return false;
  if (signals.doNotTrack.some(isDoNotTrack)) return false;
  if (signals.storage.kind !== "available") return false;
  return !signals.storage.optedOut;
}

/**
 * `document.visibilityState` を前面かどうかに読む。`"visible"` / `"hidden"` 以外 (古い
 * ブラウザの未対応・`"prerender"` など) は分からないので `null` — 呼び出し側は送らない。
 */
export function foregroundOf(state: unknown): boolean | null {
  if (state === "visible") return true;
  if (state === "hidden") return false;
  return null;
}
