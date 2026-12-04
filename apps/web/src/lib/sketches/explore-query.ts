/**
 * フィード (`/explore`) の URL のクエリ — 並びとページ送りのカーソル (#201)。
 *
 * D1 にも DOM にも触らない純ロジック。並びは 2 つ。
 *
 * - **新着** (既定。`sort` 無し) — `updated_at DESC`。カーソルは `?before=<updatedAt>.<id>`
 *   (`page-cursor.ts` — UI 刷新 U-1)
 * - **人気** (`?sort=trending`) — 日次 Cron が書く `trending_score` の高い順
 *   (ADR 0033 の決定 5)。カーソルは `?sort=trending&before=<id>`
 *
 * **人気のカーソルには作品 ID だけを載せる。** スコアはいいね数・作った時刻と合わせると
 * 閲覧数を逆算できる値で、閲覧数は作者にしか見せない (決定 6)。続きの境目のスコアは
 * 問い合わせの中で、その作品の行から引く (`store.ts` の `listTrendingSketches`)。
 *
 * **知らない値は `invalid`** (ページ側は 404 にして共有キャッシュに載せない)。
 * 知らない `sort`・空の `sort=`・新着の形のカーソルを人気に付けたもの、の
 * どれも同じ扱い。同じ中身に別の URL を持たせず、キャッシュの鍵を増やさない。
 * 新着を名指しする `?sort=latest` も作らない (既定の `/explore` と同じ中身になるため)。
 */

import { isSketchId } from "./id";
import {
  PAGE_CURSOR_PARAM,
  readPageCursor,
  type PageCursor,
} from "./page-cursor";

/** 並びを載せるクエリの名前。 */
export const SORT_PARAM = "sort";

/** 人気順の値。 */
export const TRENDING_SORT = "trending";

/** フィードのパス。 */
export const EXPLORE_PATH = "/explore";

/** フィードの並び。 */
export type ExploreSort = "latest" | "trending";

/** URL から読んだフィードの状態。 */
export type ExploreQuery =
  | { readonly sort: "latest"; readonly cursor: PageCursor | null }
  | { readonly sort: "trending"; readonly after: string | null }
  | { readonly sort: "invalid" };

/** フィードの URL から、並びとカーソルを読む。 */
export function readExploreQuery(url: URL): ExploreQuery {
  const sort = url.searchParams.get(SORT_PARAM);

  if (sort === null) {
    const cursor = readPageCursor(url);
    if (cursor.kind === "invalid") return { sort: "invalid" };
    return {
      sort: "latest",
      cursor: cursor.kind === "after" ? cursor.cursor : null,
    };
  }

  if (sort !== TRENDING_SORT) return { sort: "invalid" };

  const before = url.searchParams.get(PAGE_CURSOR_PARAM);
  if (before === null) return { sort: "trending", after: null };
  return isSketchId(before)
    ? { sort: "trending", after: before }
    : { sort: "invalid" };
}

/** その並びの 1 ページ目の URL (パスとクエリ)。並びの切り替えのリンクに使う。 */
export function exploreHref(sort: ExploreSort): string {
  return sort === "trending"
    ? `${EXPLORE_PATH}?${SORT_PARAM}=${TRENDING_SORT}`
    : EXPLORE_PATH;
}

/**
 * 人気順の続きのページの URL。カーソルは**このページに載せた最後の作品の ID**。
 *
 * 新着の `nextPageHref` と違い、今の URL の他のクエリを引き継がない。人気順の
 * URL の形はこの 2 つ (`sort` と `before`) だけなので、作り直す方が余計なものが残らない。
 */
export function trendingNextHref(lastId: string): string {
  const params = new URLSearchParams({
    [SORT_PARAM]: TRENDING_SORT,
    [PAGE_CURSOR_PARAM]: lastId,
  });
  return `${EXPLORE_PATH}?${params.toString()}`;
}
