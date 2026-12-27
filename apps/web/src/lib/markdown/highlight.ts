/**
 * Markdown のコード例に色を付ける (#1406)。
 *
 * サーバ (Workers) でもブラウザでも動く純関数。エディタの色付けは Monaco の字句解析を使うが、
 * 読むだけのページに Monaco は載せられないので、JavaScript の字句だけを自前で分ける。
 * 分ける種類と `data-token` の名前は、エディタの資料 (`scripts/editor/reference-render.ts`) と同じ。
 *
 * 構文は確かめない。書きかけや誤ったコードでも、文字はすべてそのまま残る。
 */

export type TokenKind = "comment" | "keyword" | "string" | "regexp" | "number";

export interface CodeToken {
  /** null は色を付けない文字 (名前・記号・空白)。 */
  readonly kind: TokenKind | null;
  readonly text: string;
}

/** 色を付ける言語。書かなかったときや、ほかの言語は文字のまま出す。 */
const JAVASCRIPT = new Set([
  "js",
  "javascript",
  "mjs",
  "jsx",
  "ts",
  "typescript",
]);

/** これより長いコードには色を付けない。説明の途中に置く例には十分な長さ。 */
const MAX_HIGHLIGHT_LENGTH = 20_000;

const KEYWORDS = new Set(
  (
    "as async await break case catch class const continue debugger default delete do else " +
    "export extends false finally for from function get if import in instanceof let new null of " +
    "return set static super switch this throw true try typeof undefined var void while with yield"
  ).split(" ")
);

/**
 * 正規表現を書ける位置の直前に来る語。`return /x/` は正規表現で、`a /x/ b` は割り算。
 */
const BEFORE_REGEXP = new Set(
  "await case delete do else in instanceof new of return throw typeof void yield".split(
    " "
  )
);

const PATTERNS = {
  space: /\s+/y,
  comment: /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/y,
  string:
    /"(?:[^"\\\n]|\\[\s\S])*"?|'(?:[^'\\\n]|\\[\s\S])*'?|`(?:[^`\\]|\\[\s\S])*`?/y,
  number:
    /(?:0[xob][\da-f_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:e[+-]?\d+)?)n?/iy,
  word: /[\p{L}\p{Nl}$_][\p{L}\p{Nl}\p{Mn}\p{Mc}\p{Nd}\p{Pc}$]*/uy,
  // 長さに上限を置く。閉じない `/` が並んでも、1 つごとに行末まで読み直さない。
  regexp:
    /\/(?![*/])(?:[^\\/[\n]|\\[^\n]|\[(?:[^\]\\\n]|\\[^\n]){0,40}\]){1,120}\/[a-z]*/y,
} as const;

function match(pattern: RegExp, code: string, at: number): string {
  pattern.lastIndex = at;
  return pattern.exec(code)?.[0] ?? "";
}

/** JavaScript を色の種類で分ける。つなげると必ず元の文字列に戻る。 */
export function tokenizeJavaScript(code: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  let plain = "";
  /** 次の `/` が正規表現の始まりか。値の後ろなら割り算になる。 */
  let regexpAllowed = true;
  /** 直前が `.` か。`array.of` の `of` は予約語ではない。 */
  let afterDot = false;

  const push = (kind: TokenKind | null, text: string): void => {
    if (kind === null) {
      plain += text;
      return;
    }
    if (plain !== "") tokens.push({ kind: null, text: plain });
    plain = "";
    tokens.push({ kind, text });
  };

  for (let at = 0; at < code.length;) {
    const space = match(PATTERNS.space, code, at);
    if (space !== "") {
      push(null, space);
      at += space.length;
      continue;
    }
    const comment = match(PATTERNS.comment, code, at);
    if (comment !== "") {
      push("comment", comment);
      at += comment.length;
      continue;
    }

    const word = match(PATTERNS.word, code, at);
    if (word !== "") {
      const keyword = !afterDot && KEYWORDS.has(word);
      push(keyword ? "keyword" : null, word);
      regexpAllowed = keyword && BEFORE_REGEXP.has(word);
      afterDot = false;
      at += word.length;
      continue;
    }

    const string = match(PATTERNS.string, code, at);
    const number = string === "" ? match(PATTERNS.number, code, at) : "";
    const regexp =
      string === "" && number === "" && regexpAllowed
        ? match(PATTERNS.regexp, code, at)
        : "";
    const literal = string || number || regexp;
    if (literal !== "") {
      push(
        string !== "" ? "string" : number !== "" ? "number" : "regexp",
        literal
      );
      regexpAllowed = false;
      afterDot = false;
      at += literal.length;
      continue;
    }

    const sign = code[at] ?? "";
    push(null, sign);
    regexpAllowed = !/[)\]}]/.test(sign);
    afterDot = sign === "." && code[at - 1] !== ".";
    at += 1;
  }
  if (plain !== "") tokens.push({ kind: null, text: plain });
  return tokens;
}

/**
 * コード例の中身を HTML にする。色を付けない言語なら空文字を返し、描く側の既定 (文字のまま
 * エスケープする) に任せる。
 */
export function highlightCode(
  code: string,
  language: string,
  escape: (text: string) => string
): string {
  if (!JAVASCRIPT.has(language.toLowerCase())) return "";
  if (code.length > MAX_HIGHLIGHT_LENGTH) return "";
  return tokenizeJavaScript(code)
    .map(({ kind, text }) =>
      kind === null
        ? escape(text)
        : `<span data-token="${kind}">${escape(text)}</span>`
    )
    .join("");
}
