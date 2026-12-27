/**
 * コレクションの上演の案内 (#1451 / ADR 1451)。主催が書く予定と結果。
 *
 * 予定の日時を過ぎても、上演したことにはしない。D1 にも DOM にも触らない。
 */

export const SHOW_STATES = ["planned", "canceled", "held"] as const;
export type ShowState = (typeof SHOW_STATES)[number];

export interface CollectionShow {
  /** 会場の名前と場所。書いていなければ空。 */
  readonly venue: string;
  readonly startsAt: number;
  /** null は決めていない。 */
  readonly endsAt: number | null;
  readonly state: ShowState;
}

/** 会場名の上限。所在地まで書いて 1〜2 行に収まる程度。 */
export const SHOW_VENUE_MAX_LENGTH = 200;

/** 見る人に伝える今の状態。`past` は、予定を過ぎたが結果が書かれていない。 */
export type ShowPhase = "upcoming" | "during" | "past" | "canceled" | "held";

export function showPhase(
  { state, startsAt, endsAt }: CollectionShow,
  now: number
): ShowPhase {
  if (state !== "planned") return state;
  if (now < startsAt) return "upcoming";
  return endsAt !== null && now <= endsAt ? "during" : "past";
}

/** D1 の列を読む。書くのは `parseShowChange` を通した値だけ。 */
export const readShow = (value: string | null): CollectionShow | null =>
  value === null ? null : (JSON.parse(value) as CollectionShow);
