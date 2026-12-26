/**
 * ヘッダーの検索オーバーレイに出す候補 (#396)。
 *
 * D1 にも DOM にも触らない純ロジック。打っている途中の語と、この端末で前に引いた語
 * (最近の検索) から、**手元だけで出せる候補**を組み立てる。作品名の先読みのように
 * サーバへ問い合わせる候補はここでは持たない (#396 で別に分けた)。
 *
 * 候補の並びは「今打った語で検索」を先頭に置く。Enter で候補を選ばずに送ったときの
 * 行き先 (`/search?q=…`) と同じなので、先頭が何であっても Enter の意味が変わらない。
 */

import { searchPath, tagPath } from "./content";
import { parseSearchQuery } from "./search";
import { canonicalTag } from "./tags";

/** 候補 1 行。`href` は選んだときに開く先。 */
export type SearchSuggestion =
  /** 打った語でそのまま検索する。 */
  | { readonly kind: "search"; readonly query: string; readonly href: string }
  /** 前に引いた語でもう一度検索する。 */
  | { readonly kind: "recent"; readonly query: string; readonly href: string }
  /** 打った語と同じ名前のタグの一覧へ行く。 */
  | { readonly kind: "tag"; readonly tag: string; readonly href: string };

/** 引けない語の知らせ。文は画面の言語で組む (`lib/i18n/site.ts`)。 */
export type SearchHint =
  | { readonly kind: "too-short" }
  | { readonly kind: "ignored"; readonly words: readonly string[] };

export interface SearchSuggestions {
  readonly options: readonly SearchSuggestion[];
  /**
   * 候補の欄に添える説明。打ち方の問題 (短すぎる語) を、Enter を押す前に知らせる。
   * 0 件のページへ行ってから「3 文字以上で」と言われるより手前で分かる方がよい。
   */
  readonly hint: SearchHint | null;
}

/** 最近の検索として覚えておく数。 */
export const RECENT_SEARCHES_MAX = 8;

/** 何も打っていないときに並べる最近の検索の数。 */
const RECENT_SHOWN_WHEN_EMPTY = 5;

/** 打っている途中に、打った語を含む最近の検索を添える数。 */
const RECENT_SHOWN_WHILE_TYPING = 4;

function sameQuery(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * 打った語と最近の検索から候補を組み立てる。
 *
 * - 何も打っていなければ、最近の検索だけを並べる
 * - 引ける語 (3 文字以上) があれば「『語』で作品を検索」を先頭に置く
 * - 空白を含まない 1 語でタグとして読めれば、そのタグの一覧へのリンクを添える。
 *   タグは 1〜2 文字でも付けられるので、短くて検索できない語の行き先にもなる
 * - 打った語を含む最近の検索を後ろに添える
 */
export function suggestSearch(
  raw: string,
  recent: readonly string[]
): SearchSuggestions {
  const query = raw.trim();
  if (query === "") {
    return {
      options: recent.slice(0, RECENT_SHOWN_WHEN_EMPTY).map((q) => ({
        kind: "recent" as const,
        query: q,
        href: searchPath(q),
      })),
      hint: null,
    };
  }

  const options: SearchSuggestion[] = [];
  let hint: SearchHint | null = null;

  const parsed = parseSearchQuery(query);
  if (parsed.kind === "ok") {
    options.push({ kind: "search", query, href: searchPath(query) });
    if (parsed.ignored.length > 0) {
      hint = { kind: "ignored", words: parsed.ignored };
    }
  } else if (parsed.kind === "too-short") {
    hint = { kind: "too-short" };
  }

  // `#neon` と打つ人もいるので、頭の `#` は外してタグとして読む。
  const tagWord = query.replace(/^#/u, "");
  if (!/\s/u.test(tagWord)) {
    const tag = canonicalTag(tagWord);
    if (tag !== null) options.push({ kind: "tag", tag, href: tagPath(tag) });
  }

  const needle = query.toLowerCase();
  for (const q of recent
    .filter((q) => !sameQuery(q, query) && q.toLowerCase().includes(needle))
    .slice(0, RECENT_SHOWN_WHILE_TYPING)) {
    options.push({ kind: "recent", query: q, href: searchPath(q) });
  }

  return { options, hint };
}

/**
 * 最近の検索に 1 つ足した並びを返す (新しい順)。
 *
 * 大小の違いだけの重複は前のものを落とし、新しい綴りを先頭に置く。引けない語
 * (短すぎる・空) は覚えない — 候補に出しても同じ案内に行き着くだけ。
 */
export function rememberSearch(
  recent: readonly string[],
  raw: string
): string[] {
  const query = raw.trim();
  if (parseSearchQuery(query).kind !== "ok") return [...recent];
  return [query, ...recent.filter((q) => !sameQuery(q, query))].slice(
    0,
    RECENT_SEARCHES_MAX
  );
}

/**
 * 保存先から読んだ値を最近の検索の並びへ。形が違えば空にする
 * (他のタブや古い版が書いた値でも、候補の欄を壊さない)。
 */
export function readRecentSearches(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((q): q is string => typeof q === "string" && q.trim() !== "")
    .slice(0, RECENT_SEARCHES_MAX);
}
