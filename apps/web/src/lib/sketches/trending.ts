/**
 * 人気順のスコア (#201 / ADR 0033 の決定 5)。
 *
 * D1 に触らない純ロジック。日次の Cron (`trending-store.ts`) が作品ごとにここで
 * 計算し、変わった分だけを `sketches.trending_score` へ書く。
 *
 * 式は Hacker News の順位付けと同じ形で、反応の量を経過時間で減衰させる。
 *
 *     (いいね + 閲覧 / 50) / (経過時間 [時間] + 2) ^ 1.5
 *
 * - **経過時間の起点は作品を作った時刻 (`created_at`)。** 最後に保存した時刻
 *   (`updated_at`) にすると、保存し直すだけでスコアが若返る。公開した時刻は列が無い
 * - **いいねと閲覧は通算の数。** どちらも D1 に数え直して持っている
 *   (`like_count`・`view_count`)。減衰は経過時間が受け持つ
 * - **一覧に出ない作品は 0。** 限定公開・未保存・凍結・削除済み。公開へ戻れば次の
 *   Cron で数え直される
 */

/** 閲覧何回でいいね 1 つと同じ重みにするか。 */
export const VIEWS_PER_LIKE = 50;

/** 経過時間に足す時間。作った直後の作品の分母が 0 に近付いて跳ね上がらないように。 */
export const AGE_OFFSET_HOURS = 2;

/** 減衰の強さ (経過時間の冪)。大きいほど古い作品が早く沈む。 */
export const GRAVITY = 1.5;

/**
 * スコアを丸める桁 (小数点以下)。
 *
 * 丸めないと、反応が 1 つでもある作品は減衰で毎日わずかに値が変わり、Cron が
 * 永久に書き続ける。丸めれば、十分に古くなった作品は 0 に落ちて書かれなくなる
 * (閲覧 1 だけの作品はおよそ 7 週、いいね 1 つの作品はおよそ 2 年で 0 になる)。
 * 0 に落ちた作品は、反応の無い作品と同点として並ぶ。
 */
export const SCORE_DECIMALS = 6;

const SCORE_SCALE = 10 ** SCORE_DECIMALS;

const HOUR_MS = 60 * 60 * 1000;

/** スコアの元になる作品の数。 */
export interface TrendingInput {
  readonly likes: number;
  readonly views: number;
  /** 作品を作った時刻 (ミリ秒)。 */
  readonly createdAt: number;
}

/**
 * スコアを計算する。
 *
 * 作った時刻が `now` より後 (時計のずれ) なら、作った直後として扱う。数が負や
 * 有限でない値で来たら 0 として扱う (D1 の列は 0 以上の整数だが、式を壊さない)。
 */
export function trendingScore(input: TrendingInput, now: number): number {
  const reactions = count(input.likes) + count(input.views) / VIEWS_PER_LIKE;
  if (reactions === 0) return 0;

  const ageHours = Math.max(0, now - input.createdAt) / HOUR_MS;
  const raw = reactions / (ageHours + AGE_OFFSET_HOURS) ** GRAVITY;
  return Math.round(raw * SCORE_SCALE) / SCORE_SCALE;
}

function count(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** Cron が読んだ作品 1 つ。 */
export interface TrendingRow extends TrendingInput {
  readonly id: string;
  /** 今 D1 に入っているスコア。 */
  readonly score: number;
  /** 一覧に出る作品か (公開・書き出し済み・凍結していない・削除していない)。 */
  readonly listed: boolean;
}

/** 書き換えるスコア。 */
export interface TrendingUpdate {
  readonly id: string;
  readonly score: number;
}

/**
 * 書き換えが要る作品だけを選ぶ。
 *
 * 値が変わらない作品は書かない。反応の無い作品 (大半) はずっと 0 のままなので、
 * 毎日の書き込みは反応のある作品の数で済む。
 */
export function planTrendingUpdates(
  rows: readonly TrendingRow[],
  now: number
): TrendingUpdate[] {
  const updates: TrendingUpdate[] = [];
  for (const row of rows) {
    const score = row.listed ? trendingScore(row, now) : 0;
    if (score !== row.score) updates.push({ id: row.id, score });
  }
  return updates;
}
