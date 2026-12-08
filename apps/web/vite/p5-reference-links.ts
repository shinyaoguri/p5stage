/**
 * p5.js の型定義の説明文にあるリファレンスへのリンクを、ホバーで押せる形に
 * 書き換える (Issue #195)。
 *
 * 2 系の説明文はリンクを HTML の `<a href="#/p5/fill">fill()</a>` で書いている。
 * Monaco はホバーの Markdown を HTML 無しで描く (`supportHtml` を立てない) ので、
 * タグは落ちて文字だけが残る (ADR 0030 の決定 3)。そこで**型定義を束ねるときに**
 * Markdown のリンク `[fill()](https://p5js.org/reference/p5/fill/)` へ書き換える。
 * 言語サービスは説明文をそのまま渡すので、ホバー・補完の詳細・引数のヒントの
 * どれにも同じリンクが出る。
 *
 * **書き換えるのはリファレンスを指すリンクだけ。** 説明文は第三者の文章で、
 * MDN や Wikipedia などほかのリンクは今までどおり文字として出す (押せるリンクを
 * 増やすのは p5.js のリファレンスの範囲に留める)。形が崩れたタグ (閉じていない・
 * 引用符が欠けている) も触らない。どちらも見え方は今と変わらない。
 */

/** リファレンスの URL の基点。 */
export const P5_REFERENCE_BASE = "https://p5js.org/reference/";

/** `p5` か `p5.Vector` のような、項目の持ち主。 */
const OWNER = /^p5(?:\.[A-Za-z_$][\w$]*)?$/;

/** 項目の名前。クラスのページは `p5/p5.Color` のように持ち主の名前で引く。 */
const MEMBER = /^(?:p5\.)?[A-Za-z_$][\w$]*$/;

/** 定数 (`DEGREES` / `WEBGL` …)。公式サイトでは `p5/constants/` の下にある。 */
const CONSTANT = /^[A-Z][A-Z0-9_]*$/;

/**
 * 説明文のリンク先をリファレンスの絶対 URL にする。リファレンスを指さないもの・
 * 読めない形は `null`。
 *
 * 受ける形は 3 つ。どれも公式サイトの今の構成 (`/reference/<持ち主>/<名前>/`) へ写す。
 *
 * - 2 系の説明文の相対リンク: `#/p5/fill`・`#/p5.Vector/add`・`#/p5.Color` (クラス)
 * - サイトの根からのパス: `/reference/p5/angleMode/`
 * - 公式サイトの絶対 URL: `https://p5js.org/reference/p5/setMoveThreshold`
 *
 * クエリ・断片・余分な階層の付いたものは、どのページを指すか決められないので
 * 書き換えない。
 */
export function p5ReferenceUrl(href: string): string | null {
  const segments = referenceSegments(href);
  if (segments === null) return null;

  const [owner, member, rest] = segments;
  if (owner === undefined || member === undefined) return null;

  if (owner === "p5" && member === "constants") {
    // `/reference/p5/constants/PI/` はそのまま通す。
    if (rest === undefined || segments.length !== 3) return null;
    if (!CONSTANT.test(rest)) return null;
    return `${P5_REFERENCE_BASE}p5/constants/${rest}/`;
  }
  if (segments.length !== 2) return null;
  if (!OWNER.test(owner) || !MEMBER.test(member)) return null;
  if (member.startsWith("p5.") && owner !== "p5") return null;

  // 2 系の説明文は定数も `#/p5/DEGREES` と書くが、公式サイトでは
  // `p5/constants/DEGREES/` にある (`p5/DEGREES/` は 404)。
  if (owner === "p5" && CONSTANT.test(member)) {
    return `${P5_REFERENCE_BASE}p5/constants/${member}/`;
  }
  return `${P5_REFERENCE_BASE}${owner}/${member}/`;
}

/** リンク先を `[持ち主, 名前, …]` に割る。リファレンスを指さなければ `null`。 */
function referenceSegments(href: string): string[] | null {
  let path: string;
  let hashForm = false;
  if (href.startsWith("#/")) {
    path = href.slice(2);
    hashForm = true;
  } else if (href.startsWith("/reference/")) {
    path = href.slice("/reference/".length);
  } else if (href.startsWith(P5_REFERENCE_BASE)) {
    path = href.slice(P5_REFERENCE_BASE.length);
  } else {
    return null;
  }

  // クエリ・断片・空白の混じった段は、呼び出し側が名前の形 (OWNER / MEMBER /
  // CONSTANT) で弾く。
  if (path.endsWith("/")) path = path.slice(0, -1);
  const segments = path.split("/");
  if (segments.some((segment) => segment === "")) return null;

  // 相対リンクはクラスのページを `#/p5.Color` と 1 段で書く。サイトでは
  // `p5/p5.Color/` にあるので、持ち主の `p5` を補う。
  if (hashForm && segments.length === 1) {
    const [only] = segments as [string];
    return only.startsWith("p5.") ? ["p5", only] : null;
  }
  return segments;
}

/**
 * `<a …>…</a>` を 1 つ取り出す。属性に `<` `>` を含まず、文字に `<` を含まない
 * (入れ子や閉じていないタグを跨いで飲み込まない) ものだけ。
 */
const ANCHOR = /<a\s([^<>]*)>([^<]*?)<\/a\s*>/g;

/** `href` の値。二重引用符で閉じているものだけ。 */
const HREF = /(?:^|\s)href\s*=\s*"([^"<>]*)"/;

/**
 * 説明文の中のリファレンスへのリンクを Markdown のリンクへ書き換える。
 *
 * 書き換えないもの (元の文字のまま残す):
 *
 * - リファレンスを指さないリンク (`p5ReferenceUrl` が `null`)
 * - 文字に `[` `]` を含むもの (Markdown のリンクの文字の境界と紛れる)
 * - 文字が JSDoc の終わり (`*\/`) や段落の区切り (空行) を跨ぐもの。閉じ忘れた
 *   タグから遠くの `</a>` まで取り込んでしまった形で、Markdown のリンクは段落を跨げない
 *
 * 文字が空のリンクは名前を文字にする (`[](…)` は見えない)。
 */
export function linkP5References(source: string): string {
  return source.replace(ANCHOR, (whole, attributes: string, text: string) => {
    const href = HREF.exec(attributes)?.[1];
    if (href === undefined) return whole;
    const url = p5ReferenceUrl(href);
    if (url === null) return whole;
    if (/[[\]]/.test(text)) return whole;
    if (text.includes("*/") || /\n[\s*]*\n/.test(text)) return whole;

    const label = text.trim() === "" ? referenceLabel(url) : text;
    return `[${label}](${url})`;
  });
}

/** URL の最後の段 (`…/p5/fill/` なら `fill`)。 */
function referenceLabel(url: string): string {
  const segments = url.slice(P5_REFERENCE_BASE.length, -1).split("/");
  return segments[segments.length - 1] ?? url;
}
