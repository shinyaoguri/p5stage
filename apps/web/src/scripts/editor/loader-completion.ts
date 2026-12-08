/**
 * 読み込み関数の文字列引数に、作品が持つ名前を候補として出すための読み取り
 * (Issue #104 の段階 3)。
 *
 * `loadImage("cta.png")` のような打ち間違いは、p5 では**実行時に静かに失敗する**
 * (画像が出ないだけで、どこが違うかは言われない)。名前を選ばせれば起きない。
 *
 * ここにあるのは副作用の無い判定だけで、Monaco には触れない (候補として登録するのは
 * loader-completion-source.ts)。見るのは 2 つ。
 *
 * - カーソルの手前の文字列から、**どの読み込み関数の第 1 引数の文字列の中か**
 * - その関数が読める名前はどれか (アセットは MIME で、タブのファイルは拡張子で絞る)
 *
 * 文脈の判定は**その 1 行だけ**を見る。言語サービスの構文木までは引かないので、
 * 引数を次の行へ折り返した呼び出し (`loadImage(` で改行) には出ない。出ないだけで、
 * 関係の無い場所に出ることは無い側へ倒してある。
 */

import {
  ASSET_MANIFEST_FILE,
  assetMimeForFileName,
  parseAssetManifest,
  type AssetMime,
} from "@p5stage/shared";

/** 文字列を開く引用符。打つとここへ候補を出しに行く文字でもある。 */
export const STRING_QUOTES = ['"', "'", "`"] as const;

export type StringQuote = (typeof STRING_QUOTES)[number];

/** MIME の指定。`/` で終わるものは前方一致 (`image/` は画像すべて)。 */
type MimePattern = AssetMime | `${string}/`;

/**
 * 読み込み関数 1 つ (や、HTML の要素の属性 1 つ — html-reference-completion.ts) が
 * 読めるもの。
 */
export interface NameRule {
  /** 読めるアセットの MIME。 */
  readonly mimes: readonly MimePattern[];
  /**
   * MIME を持たないファイルを拡張子で受ける。
   *
   * アセットの allowlist (要件 3.3) に無い形式 — シェーダや XML — は、タブに並ぶ
   * テキストのファイルとしてしか作品に入らない。そちらは名前でしか見分けられない。
   */
  readonly extensions?: readonly string[];
}

const IMAGE: readonly MimePattern[] = ["image/"];
const AUDIO: readonly MimePattern[] = ["audio/"];
const FONT: readonly MimePattern[] = ["font/"];
/** データ (JSON・CSV・テキスト)。中身の形までは MIME から分からないので 1 群で扱う。 */
const DATA: readonly MimePattern[] = [
  "application/json",
  "text/csv",
  "text/plain",
];

/**
 * 読み込み関数と、それが読める形式の対応。**ここ 1 か所にだけ置く。**
 *
 * 載せるのは「第 1 引数がファイルの名前」の関数。`createVideo` を載せていないのは、
 * アセットの allowlist に動画がまだ無く、出せる候補が 1 つも無いため (allowlist に
 * 足したときは、test/loader-completion.test.ts が「どの関数も読めない形式がある」と
 * 落ちて気付ける)。
 *
 * 絞る基準は「アセットの種類」ではなく**その関数が実際に読めるか**。読めない形式を
 * 候補に出すと、選んだものが実行時に静かに失敗する。
 */
const LOADER_RULES = {
  loadImage: { mimes: IMAGE },
  createImg: { mimes: IMAGE },
  loadSound: { mimes: AUDIO },
  createAudio: { mimes: AUDIO },
  // p5 の `loadModel` が読むのは OBJ と STL だけ。allowlist にある glTF は 3D モデル
  // だが読めないので出さない。STL は allowlist に無く、タブのファイル (テキストの
  // STL) としてしか作品に入らない。
  loadModel: { mimes: ["model/obj"], extensions: [".stl"] },
  loadFont: { mimes: FONT },
  loadJSON: { mimes: DATA },
  loadStrings: { mimes: DATA },
  loadTable: { mimes: DATA, extensions: [".tsv"] },
  loadXML: { mimes: [], extensions: [".xml"] },
  loadShader: { mimes: [], extensions: [".vert", ".frag", ".glsl"] },
  // バイト列として読むだけなので、形式を問わない。`model/` は glTF も含む 3D モデル
  // 全部で、p5 に読む関数が無い glTF はここにだけ出る。
  loadBytes: { mimes: [...IMAGE, ...AUDIO, "model/", ...FONT, ...DATA] },
} as const satisfies Record<string, NameRule>;

/** 候補を出す読み込み関数の名前。 */
export type LoaderName = keyof typeof LOADER_RULES;

/** 候補を出す読み込み関数の一覧。 */
export const LOADER_NAMES = Object.keys(LOADER_RULES) as LoaderName[];

function isLoaderName(name: string): name is LoaderName {
  // `in` では引かない。`toString(` や `constructor(` がプロトタイプ側で当たる。
  return Object.hasOwn(LOADER_RULES, name);
}

/** その規則はこの MIME のアセットを読めるか。 */
function ruleAcceptsMime(rule: NameRule, mime: AssetMime): boolean {
  return rule.mimes.some((pattern) =>
    pattern.endsWith("/") ? mime.startsWith(pattern) : mime === pattern
  );
}

/** その関数はこの MIME のアセットを読めるか。 */
export function loaderAcceptsMime(
  loader: LoaderName,
  mime: AssetMime
): boolean {
  return ruleAcceptsMime(LOADER_RULES[loader], mime);
}

/**
 * その規則はこの名前のファイル (タブに並ぶテキスト) を読めるか。
 *
 * ファイルは MIME を持たないので、拡張子から決める。アセットと同じ形式
 * (`data.json` など) は allowlist の対応表で MIME に直して同じ規則に通し、
 * allowlist に無い形式だけを `extensions` で受ける。
 */
function ruleAcceptsFileName(rule: NameRule, name: string): boolean {
  const mime = assetMimeForFileName(name);
  if (mime !== null && ruleAcceptsMime(rule, mime)) return true;

  const lower = name.toLowerCase();
  return (rule.extensions ?? []).some((extension) => lower.endsWith(extension));
}

/**
 * カーソルがいる文字列の中身。位置は**行頭から数えた文字数** (0 始まり)。
 *
 * 文字列リテラルの型の補完 (string-literal-completion.ts) も同じ読み方をする。
 */
export interface StringContent {
  /** 文字列を開いている引用符。 */
  readonly quote: StringQuote;
  /** 文字列の中身が始まる位置 (開きの引用符の次)。 */
  readonly start: number;
  /**
   * 文字列の中身が終わる位置 (閉じの引用符の手前)。
   *
   * まだ閉じていなければカーソルの位置。行末までを中身と見なすと、候補を選んだ
   * 拍子に後ろのコードまで消す。
   */
  readonly end: number;
  /** カーソルまでに打ってある中身。 */
  readonly typed: string;
}

/** カーソルがいる文字列引数。 */
export interface LoaderStringContext extends StringContent {
  /** どの読み込み関数の第 1 引数か。 */
  readonly loader: LoaderName;
}

function isStringQuote(char: string | undefined): char is StringQuote {
  return (STRING_QUOTES as readonly (string | undefined)[]).includes(char);
}

/**
 * 行の頭からカーソルまでを読んで、開いたままの文字列を探す。無ければ null。
 *
 * 末尾から正規表現で遡ると、`text("loadImage('")` のような**文字列の中の引用符**を
 * 開きと読み違える。頭から順に、文字列・コメントの内外を数えていく。
 */
function findOpenString(
  before: string
): { quote: StringQuote; start: number } | null {
  let open: { quote: StringQuote; start: number } | null = null;

  for (let index = 0; index < before.length; index += 1) {
    const char = before[index];

    if (open !== null) {
      // エスケープされた次の 1 文字は、引用符でも閉じにならない。
      if (char === "\\") index += 1;
      else if (char === open.quote) open = null;
      continue;
    }

    if (isStringQuote(char)) {
      open = { quote: char, start: index + 1 };
      continue;
    }

    if (char !== "/") continue;
    const next = before[index + 1];
    // 行コメントの中。ここから先に文字列は無い。
    if (next === "/") return null;
    if (next === "*") {
      const close = before.indexOf("*/", index + 2);
      // ブロックコメントが閉じていない = カーソルはコメントの中。
      if (close === -1) return null;
      index = close + 1;
    }
  }

  return open;
}

/**
 * カーソルから閉じの引用符までの長さ。この行で閉じていなければ 0。
 *
 * 次に現れる同じ引用符が、閉じとは限らない。`loadImage("|, 0); text("hi")` の
 * ように閉じを欠いた行では、それは**後ろにある別の文字列の開き**で、そこまでを
 * 中身と見なすと間のコードを消す。閉じと読んだ後ろに開いたままの文字列が残るなら、
 * 読み違えているので閉じていないものとして扱う。
 */
function lengthToClosingQuote(after: string, quote: StringQuote): number {
  for (let index = 0; index < after.length; index += 1) {
    const char = after[index];
    if (char === "\\") {
      index += 1;
    } else if (char === quote) {
      return findOpenString(after.slice(index + 1)) === null ? index : 0;
    }
  }
  return 0;
}

/**
 * 文字列の直前が `名前(` で終わっているか。空白は挟んでよい。
 *
 * 一致はいちばん左から探されるので、名前は**識別子の頭から**取れる
 * (`myloadImage(` は `loadImage` ではなく `myloadImage` として読む)。
 */
const CALL_OPENING = /([A-Za-z_$][\w$]*)\s*\(\s*$/;

/**
 * カーソルが、丸ごと置き換えてよい文字列の中にいるかを判定する。いなければ null。
 *
 * 式を含むテンプレートは、中身がリテラルではなく組み立てた値なので null。
 *
 * @param before その行の、カーソルより前
 * @param after その行の、カーソルより後ろ (置き換える範囲を決めるのに使う)
 */
export function stringContentAt(
  before: string,
  after: string
): StringContent | null {
  const open = findOpenString(before);
  if (open === null) return null;

  const typed = before.slice(open.start);
  if (open.quote === "`" && typed.includes("${")) return null;

  return {
    quote: open.quote,
    start: open.start,
    end: before.length + lengthToClosingQuote(after, open.quote),
    typed,
  };
}

/**
 * カーソルが「読み込み関数の第 1 引数の文字列の中」にいるかを判定する。
 * いなければ null。
 *
 * @param before その行の、カーソルより前
 * @param after その行の、カーソルより後ろ (置き換える範囲を決めるのに使う)
 */
export function loaderStringContext(
  before: string,
  after: string
): LoaderStringContext | null {
  const content = stringContentAt(before, after);
  if (content === null) return null;

  // 引用符の直前が `名前(` でなければ、2 つ目以降の引数か、呼び出しの外。
  const call = CALL_OPENING.exec(before.slice(0, content.start - 1));
  const name = call?.[1];
  if (name === undefined || !isLoaderName(name)) return null;

  return { loader: name, ...content };
}

/** 候補の出どころになる、作品の今の姿。 */
export interface LoaderProject {
  /** タブに並ぶファイルの名前 (並び順のまま)。 */
  readonly fileNames: readonly string[];
  /** `assets.json` の中身。無ければ null。 */
  readonly manifest: string | null;
}

/** 候補 1 件。 */
export interface LoadableName {
  /** コードに書く名前。 */
  readonly name: string;
  /** アセットなら配信時の MIME。タブのファイルは持たないので null。 */
  readonly mime: AssetMime | null;
}

/**
 * 規則に合う名前を並べる。アセットが先 (名前順)、タブのファイルが後 (タブの並び順)。
 *
 * **打ってある途中の文字では絞らない。** 絞り込みは Monaco の側が曖昧一致で行うので、
 * ここで前方一致に絞ると `png` と打って `cat.png` を探すことができなくなる。
 *
 * 読めないマニフェストからはアセットを出さない (実行時の名前解決も同じ読み方で
 * 諦める — `assetUrlsForFiles`)。タブのファイルはマニフェストに依らないので出す。
 */
export function namesMatchingRule(
  rule: NameRule,
  project: LoaderProject
): LoadableName[] {
  const names: LoadableName[] = [];
  const seen = new Set<string>();

  const parsed =
    project.manifest === null ? null : parseAssetManifest(project.manifest);
  if (parsed !== null && parsed.ok) {
    const assets = parsed.manifest.assets;
    for (const name of Object.keys(assets).sort((a, b) => a.localeCompare(b))) {
      const mime = assets[name]?.mime;
      if (mime === undefined || !ruleAcceptsMime(rule, mime)) continue;
      names.push({ name, mime });
      seen.add(name);
    }
  }

  for (const name of project.fileNames) {
    // マニフェスト自身は機械が書くファイルで、スケッチが読む相手ではない。
    if (name === ASSET_MANIFEST_FILE) continue;
    // 同じ名前がアセットにもある (保存で断られる形)。二度は並べない。
    if (seen.has(name)) continue;
    if (!ruleAcceptsFileName(rule, name)) continue;
    names.push({ name, mime: null });
    seen.add(name);
  }

  return names;
}

/** その読み込み関数に渡せる名前を並べる (並びは `namesMatchingRule`)。 */
export function loadableNames(
  loader: LoaderName,
  project: LoaderProject
): LoadableName[] {
  return namesMatchingRule(LOADER_RULES[loader], project);
}

/**
 * 名前を文字列リテラルの中へそのまま書ける形にする。
 *
 * ファイル名には引用符を使える (`fileNameError` は止めていない)。そのまま入れると
 * 文字列がそこで閉じて、後ろが構文エラーになる。`\` と `/` は名前に使えないので、
 * 潰す相手は開いている引用符と、テンプレートの `${` だけ。
 */
export function escapeForStringLiteral(
  name: string,
  quote: StringQuote
): string {
  const escaped = name.replaceAll(quote, `\\${quote}`);
  return quote === "`" ? escaped.replaceAll("${", "\\${") : escaped;
}
