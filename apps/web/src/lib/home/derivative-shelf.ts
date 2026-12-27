/**
 * トップページの「派生が続いている作品」の棚 (#454 / ADR 0146)。
 *
 * 直近 `DERIVATIVE_WINDOW_MS` に 2 人以上から派生された作品を、派生した作者の多い順に並べ、
 * 1 件を「元の作品 → 新しい派生 → その先の派生」の木で出す (#1372)。数える派生と並べ方は
 * `lib/sketches/derivatives.ts` の問い合わせが決める。
 *
 * **そういう作品が `MIN_DERIVATIVE_ROWS` つに満たなければ棚ごと出さない** (null)。少ない棚で
 * 「派生が少ない」ことを入口に見せない — タグ・スタジオの棚の `MIN_SHELF_CARDS` と同じ扱い。
 *
 * 並べる根拠の数は返さない。画面にも出さない (ADR 0033 決定 6)。
 */

import { cachedData } from "../http/read-cache";
import { toSketchCards, type SketchCard } from "../sketches/card";
import {
  listDerivedOriginals,
  listNewestDerivatives,
} from "../sketches/derivatives";
import type { SketchWithOwner } from "../sketches/sketch";

/** 数える派生の期間 (作られてから 30 日)。 */
export const DERIVATIVE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** 行にする最少の作者の数。1 人だけの派生は「続いている」と言わない。 */
export const MIN_DERIVATIVE_AUTHORS = 2;

/** 棚を出す最少の行の数。 */
export const MIN_DERIVATIVE_ROWS = 3;

/** 棚に並べる行の数 (広い画面で 2 行ずつ 2 段)。 */
export const DERIVATIVE_ROW_COUNT = 4;

/** 1 行に並べる派生の数。元の作品と合わせて 4 枚で、広い画面の棚の半分の幅になる。 */
export const DERIVATIVES_PER_ROW = 3;

/** 棚に並べる派生。 */
export interface ShelfDerivative<T> {
  readonly work: T;
  /** 派生した時刻。 */
  readonly derivedAt: number;
  /** 派生した人が書いた「何を変えたか」。空なら出さない。 */
  readonly note: string;
  /** この派生から、ほかの人が続けた最新の 1 件。 */
  readonly next: Omit<ShelfDerivative<T>, "next"> | null;
}

/** 棚の 1 行。 */
export interface DerivativeRow<T> {
  readonly original: T;
  /** 新しく作られた順。作者は互いに違い、元の作品の作者とも違う。 */
  readonly derivatives: readonly ShelfDerivative<T>[];
}

/**
 * 元の作品 (並びの順) に、それぞれの派生を添えて行にする。行が足りなければ null。
 *
 * 2 つの問い合わせの間に派生が外れることがある (非公開化・凍結)。作者が 2 人に満たなく
 * なった行は、行にする条件を満たさないのでここで落とす。
 */
export function pickDerivativeShelf(
  originals: readonly SketchWithOwner[],
  derivatives: readonly SketchWithOwner[],
  followers: readonly SketchWithOwner[] = []
): readonly DerivativeRow<SketchWithOwner>[] | null {
  const rows = originals
    .map((original) => ({
      original,
      derivatives: derivatives
        .filter((sketch) => sketch.forkedFromSketchId === original.id)
        .map((work) => {
          const next = followers.find(
            (sketch) => sketch.forkedFromSketchId === work.id
          );
          return {
            work,
            derivedAt: work.createdAt,
            note: work.remixNote,
            next:
              next === undefined
                ? null
                : {
                    work: next,
                    derivedAt: next.createdAt,
                    note: next.remixNote,
                  },
          };
        }),
    }))
    .filter((row) => row.derivatives.length >= MIN_DERIVATIVE_AUTHORS);
  return rows.length >= MIN_DERIVATIVE_ROWS ? rows : null;
}

/**
 * 棚に並べるカード。出す行が足りなければ null (棚を出さない)。
 *
 * 期間の中の公開作品を読む集計なので、結果を 60 秒共有する (`popularTags` と同じ)。共有するのは
 * 公開のカードだけ。`cachedData` は null を覚えないので、**出さないときは空の配列で覚える** —
 * 棚が出ない間こそ、開くたびに集計を流すことになる。
 */
export async function loadDerivativeShelf(
  db: D1Database,
  now: number,
  thumbnailOrigin: string | null,
  showLive: boolean
): Promise<readonly DerivativeRow<SketchCard>[] | null> {
  const key = encodeURIComponent(JSON.stringify([thumbnailOrigin, showLive]));
  const rows = await cachedData("derivative-shelf/" + key, async () => {
    const since = now - DERIVATIVE_WINDOW_MS;
    const originals = await listDerivedOriginals(
      db,
      since,
      MIN_DERIVATIVE_AUTHORS,
      DERIVATIVE_ROW_COUNT
    );
    if (originals.length < MIN_DERIVATIVE_ROWS) return [];
    const derivatives = await listNewestDerivatives(
      db,
      originals.map((original) => original.id),
      since,
      DERIVATIVES_PER_ROW
    );
    const followers = await listNewestDerivatives(
      db,
      derivatives.map((derivative) => derivative.id),
      since,
      1
    );
    const card = (sketch: SketchWithOwner) =>
      toSketchCards([sketch], thumbnailOrigin, showLive)[0]!;
    return (pickDerivativeShelf(originals, derivatives, followers) ?? []).map(
      (row) => ({
        original: card(row.original),
        derivatives: row.derivatives.map(({ work, next, ...rest }) => ({
          ...rest,
          work: card(work),
          next: next === null ? null : { ...next, work: card(next.work) },
        })),
      })
    );
  });
  return rows.length === 0 ? null : rows;
}
