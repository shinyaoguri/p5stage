/**
 * index.html の `src` / `href` に、作品が持つ名前を候補として出すための読み取り
 * (Issue #220)。
 *
 * 実行環境は HTML の `src` / `href` を、タブのファイルとアセットの両方へ解決する
 * (apps/preview/client/src/build-html.ts の `rewriteFileReferences`)。名前の打ち間違いは
 * 読み込み関数と同じく**実行時に静かに失敗する**ので、名前を選ばせる。
 *
 * ここにあるのは副作用の無い判定だけで、Monaco には触れない (候補として登録するのは
 * html-reference-completion-source.ts)。見るのは 2 つ。
 *
 * - カーソルの手前から、**どの要素のどの属性の、引用符で開いた値の中か**
 * - その要素が読める名前はどれか (読み込み関数と同じ規則の持ち方 — `LOADER_RULES`)
 *
 * 文脈の判定は読み込み関数の補完と同じく**その 1 行だけ**を見る。タグを次の行へ
 * 折り返した書き方 (`<img` で改行して `src="`) には出ない。出ないだけで、関係の無い
 * 場所に出ることは無い側へ倒してある。
 */

import {
  namesMatchingRule,
  type LoadableName,
  type LoaderProject,
  type NameRule,
  type StringQuote,
} from "./loader-completion";

/** 属性値を開く引用符。打つとここへ候補を出しに行く文字でもある。 */
export const ATTRIBUTE_QUOTES = [
  '"',
  "'",
] as const satisfies readonly StringQuote[];

export type AttributeQuote = (typeof ATTRIBUTE_QUOTES)[number];

/**
 * 要素と属性ごとの、読める形式。**ここ 1 か所にだけ置く。**
 *
 * 絞る基準は読み込み関数と同じく**その要素が実際に読めるか**。
 *
 * - `script` / `link` はタブのテキストのファイルを拡張子で受ける (アセットの allowlist
 *   に JavaScript と CSS は無い)
 * - `video` は allowlist に動画がまだ無く、今は何も出ない (`LOADER_RULES` に
 *   `createVideo` を載せていないのと同じ事情。表に置いておくのは、allowlist に足した
 *   ときに test/html-reference-completion.test.ts が気付かせるため)
 * - `a[href]` は載せない。読み込むのではなく移る先で、作品のファイルへ移っても
 *   実行環境の中で開けない
 */
const HTML_REFERENCE_RULES = {
  "script[src]": { mimes: [], extensions: [".js", ".mjs"] },
  "link[href]": { mimes: [], extensions: [".css"] },
  "img[src]": { mimes: ["image/"] },
  "audio[src]": { mimes: ["audio/"] },
  "video[src]": { mimes: ["video/"] },
  // `<audio>` と `<video>` のどちらの中にも置ける。
  "source[src]": { mimes: ["audio/", "video/"] },
} as const satisfies Record<string, NameRule>;

/** 候補を出す `要素[属性]`。 */
export type HtmlReferenceTarget = keyof typeof HTML_REFERENCE_RULES;

/** 候補を出す `要素[属性]` の一覧。 */
export const HTML_REFERENCE_TARGETS = Object.keys(
  HTML_REFERENCE_RULES
) as HtmlReferenceTarget[];

function isHtmlReferenceTarget(name: string): name is HtmlReferenceTarget {
  // `in` では引かない。プロトタイプ側の名前に当たらないようにする。
  return Object.hasOwn(HTML_REFERENCE_RULES, name);
}

/** カーソルがいる属性値。位置は**行頭から数えた文字数** (0 始まり)。 */
export interface HtmlReferenceContext {
  /** どの要素のどの属性か。 */
  readonly target: HtmlReferenceTarget;
  /** 値を開いている引用符。 */
  readonly quote: AttributeQuote;
  /** 値の中身が始まる位置 (開きの引用符の次)。 */
  readonly start: number;
  /** 値の中身が終わる位置 (閉じの引用符の手前)。閉じていなければカーソルの位置。 */
  readonly end: number;
  /** カーソルまでに打ってある中身。 */
  readonly typed: string;
}

function isAttributeQuote(char: string | undefined): char is AttributeQuote {
  return (ATTRIBUTE_QUOTES as readonly (string | undefined)[]).includes(char);
}

/** タグの開き (`<img`)。要素名は文字で始まる。 */
const TAG_OPENING = /^<([A-Za-z][\w-]*)/;

/** 値の引用符の直前が `属性名=` で終わっているか。空白は挟んでよい。 */
const ATTRIBUTE_NAME = /([^\s"'<>/=]+)\s*=\s*$/;

/**
 * カーソルから閉じの引用符までの長さ。この行で閉じていなければ 0。
 *
 * 閉じより先にタグの区切り (`<` / `>`) が現れたら、閉じを欠いた値と読む。そこから
 * 先は別のタグで、そこまでを中身と見なすと間のコードを消す。
 */
function lengthToClosingQuote(after: string, quote: AttributeQuote): number {
  const close = after.indexOf(quote);
  if (close === -1) return 0;
  return /[<>]/.test(after.slice(0, close)) ? 0 : close;
}

/**
 * カーソルが「表にある要素の、表にある属性の、引用符で開いた値の中」にいるかを
 * 判定する。いなければ null。
 *
 * 頭から順に、タグ・属性値・コメントの内外を数えていく (末尾から遡ると、値の中の
 * `<` や `"` を区切りと読み違える)。引用符の無い値 (`src=a.png`) には出さない。
 *
 * @param before その行の、カーソルより前
 * @param after その行の、カーソルより後ろ (置き換える範囲を決めるのに使う)
 */
export function htmlReferenceContext(
  before: string,
  after: string
): HtmlReferenceContext | null {
  /** 開いているタグ。要素名と、属性が始まる位置。 */
  let tag: { name: string; attributesStart: number } | null = null;

  let index = 0;
  while (index < before.length) {
    if (tag === null) {
      if (before.startsWith("<!--", index)) {
        const close = before.indexOf("-->", index + 4);
        // コメントが閉じていない = カーソルはコメントの中。
        if (close === -1) return null;
        index = close + 3;
        continue;
      }
      const opening =
        before[index] === "<" ? TAG_OPENING.exec(before.slice(index)) : null;
      if (opening !== null) {
        const length = opening[0].length;
        tag = {
          name: (opening[1] ?? "").toLowerCase(),
          attributesStart: index + length,
        };
        index += length;
      } else {
        index += 1;
      }
      continue;
    }

    const char = before[index];
    if (char === ">") {
      tag = null;
      index += 1;
      continue;
    }
    if (!isAttributeQuote(char)) {
      index += 1;
      continue;
    }

    const close = before.indexOf(char, index + 1);
    if (close !== -1) {
      // 閉じた値。中身は読み飛ばす (値の中の `>` でタグを閉じない)。
      index = close + 1;
      continue;
    }

    // カーソルはこの値の中にいる。
    const attribute = ATTRIBUTE_NAME.exec(
      before.slice(tag.attributesStart, index)
    )?.[1];
    if (attribute === undefined) return null;
    const target = `${tag.name}[${attribute.toLowerCase()}]`;
    if (!isHtmlReferenceTarget(target)) return null;

    const start = index + 1;
    return {
      target,
      quote: char,
      start,
      end: before.length + lengthToClosingQuote(after, char),
      typed: before.slice(start),
    };
  }

  return null;
}

/**
 * 実行環境が作品のファイルの名前として読まない形。
 *
 * 実行環境は `src="…"` を引用符で区切って読み、`?` と `#` から後ろをクエリ・
 * フラグメントとして落とし、`名前:` で始まる値は外の URL (`https:` など) として
 * 書き換えない (apps/preview/client/src/build-html.ts の `REFERENCE_ATTRIBUTE` と
 * `normalizeFileRef`)。これらの名前は、書いてもそのファイルには届かない。
 */
function isUnresolvable(name: string): boolean {
  return /[?#]/.test(name) || /^[a-z][a-z0-9+.-]*:/i.test(name);
}

/**
 * その要素の属性に書ける名前を並べる。アセットが先 (名前順)、タブのファイルが後
 * (タブの並び順)。読み込み関数の補完と同じ並び。
 *
 * 開いている引用符を含む名前は、その引用符の値の中には書けない (エスケープの
 * `&quot;` は実行環境が名前として読み直さない) ので出さない。
 */
export function htmlReferenceNames(
  target: HtmlReferenceTarget,
  quote: AttributeQuote,
  project: LoaderProject
): LoadableName[] {
  return namesMatchingRule(HTML_REFERENCE_RULES[target], project).filter(
    ({ name }) => !name.includes(quote) && !isUnresolvable(name)
  );
}
