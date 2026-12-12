/**
 * スタジオの一覧・トップの棚・検索 (#455 / ADR 0116) の形と純ロジック。
 *
 * D1 に触らない (`store.ts` の `listPublicStudios` / `searchPublicStudios` が引く)。
 *
 * **載るスタジオ**: 見える範囲が `public` で、削除しておらず、運営の処分 (`moderation_hold` —
 * `pending` も `hidden` も) が無いもの。
 *
 * **受付中の回**: 準備中でなく、受付が始まっていて (`opens_at` が無いか過ぎた)、締切があり、
 * まだ締切を過ぎていない (締切ちょうどは受付中 — `isAfterDeadline` と同じ境界) コレクション。
 * 受付を閉じたスタジオには無い。締切の無いコレクションは「回」に数えない。
 *
 * **並び**: 受付中の回のあるスタジオを、最も近い締切の順に前へ。その後ろに受付中の回の無い
 * スタジオを、作った順の新しい順に。
 *
 * **作品数**: 所属していない人にスタジオのページで見える作品の数 (`isEntryShown(null, …)` と
 * 同じ規則 — 準備中のコレクション、主催だけのコレクションのメンバーの作品、`members` の間に
 * 出された限定公開の作品、削除した作品を数えない)。同じ作品が複数の回にあっても 1。
 */

/** 一覧のカード 1 枚。 */
export interface ListedStudio {
  readonly id: string;
  readonly title: string;
  /** 主催 (作成者) の login。 */
  readonly ownerLogin: string;
  readonly createdAt: number;
  /** 締切の最も近い受付中の回。無ければ null。 */
  readonly openRound: {
    readonly title: string;
    readonly deadlineAt: number;
  } | null;
  /** 所属していない人に見える作品の数。 */
  readonly works: number;
}

/** 一覧のページに並べる上限。ページ送りは数が増えてから足す (ADR 0116 の決定 2)。 */
export const STUDIO_LIST_LIMIT = 60;

/** 検索の結果に並べる上限 (ADR 0116 の決定 4)。 */
export const STUDIO_SEARCH_LIMIT = 6;

/** 一覧のパス (ADR 0116 の決定 2)。ログインした人の自分の一覧 (`/studios`) とは別。 */
export const STUDIO_LIST_PATH = "/explore/studios";

/** LIKE の特別な字 (`%` `_` と、ESCAPE に使う `\`) を字として扱う。 */
export function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** 語を含む LIKE のパターン (`ESCAPE '\'` と組で使う)。 */
export function containsPattern(term: string): string {
  return `%${escapeLike(term)}%`;
}
