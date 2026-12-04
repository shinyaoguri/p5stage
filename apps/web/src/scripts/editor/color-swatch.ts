/**
 * 色の値に、インラインの色見本を出すための読み取りと書き戻し (Issue #193)。
 *
 * `fill(255, 120, 160)` のように数値で書いた色は、打った数字からは見た目が浮かばない。
 * 色見本を横に出し、クリックで開くピッカーから選べるようにする。
 *
 * ここにあるのは副作用の無い判定だけで、Monaco には触れない (色見本として登録するのは
 * color-swatch-source.ts)。受け持つのは 3 つ。
 *
 * - **どこに色があるか**。色の関数 (`COLOR_FUNCTIONS`) の数値の引数と、中身が丸ごと
 *   CSS の色の文字列リテラル (`'#141414'`・`'rgb(0, 0, 0)'` など)
 * - **数値を色として読んでよいか**。`colorMode(HSB)` などで色空間や値の範囲を
 *   切り替えた作品では、同じ数字が別の色になる
 * - **ピッカーで選んだ色を、元の書き方に戻す**。数値なら数値で、16 進なら 16 進で
 *
 * 判定は**出さない側に倒してある**。読み違えて嘘の色を見せるくらいなら出さない。
 */

/** 色 1 つ。各成分は 0〜1 (Monaco の `IColor` と同じ形)。 */
export interface Rgba {
  readonly red: number;
  readonly green: number;
  readonly blue: number;
  readonly alpha: number;
}

/**
 * 数値の引数に色見本を出す関数。**ここ 1 か所にだけ置く。**
 *
 * どれも p5 2 系 (ADR 0030) で `(gray)`・`(gray, alpha)`・`(v1, v2, v3)`・
 * `(v1, v2, v3, alpha)` の 4 つの形を受け、既定の `colorMode` (RGB・各 0〜255) で
 * 同じ読み方をする。載せた名前がその形を持ち続けることは、
 * test/color-swatch.test.ts が手元の p5 の型定義と突き合わせて見る。
 *
 * 載せていないもの。
 *
 * - `specularMaterial` などの WebGL の材質と `ambientLight` などの光。形は同じだが、
 *   入門の教材でまず書くものではなく、光は位置の引数が続く形もある
 * - `clear(r, g, b, a)`。WebGL では 0〜1 で読む
 *
 * 文字列の色は関数を問わずに出す (下の `findColorLiterals`)。
 */
export const COLOR_FUNCTIONS: readonly string[] = [
  "fill",
  "stroke",
  "background",
  "color",
  "tint",
];

/** 色の値が書かれた場所。位置は**ファイルの頭から数えた文字数** (0 始まり)。 */
export interface ColorLiteral {
  /** 色の書き始め。数値なら最初の引数の頭、文字列なら開きの引用符の次。 */
  readonly start: number;
  /** 色の書き終わり (この位置は含まない)。 */
  readonly end: number;
  readonly color: Rgba;
}

/** 読み取りで拾うもの。 */
type Token =
  /** 閉じている `'…'` か `"…"`。`start` は開きの、`end` は閉じの引用符の位置。 */
  | { readonly kind: "string"; readonly start: number; readonly end: number }
  /**
   * `名前(` の形。`open` は `(` の位置。`member` は `p.fill(` のようにメンバとして
   * 呼んでいるか。
   */
  | {
      readonly kind: "call";
      readonly name: string;
      readonly member: boolean;
      readonly open: number;
    };

const IDENTIFIER_START = /[A-Za-z_$]/;
const IDENTIFIER_PART = /[\w$]/;

/**
 * ソースを頭から読み、文字列と呼び出しを順に拾う。**コメントの中は読まない。**
 *
 * 構文木までは引かない (色見本は編集のたびに数え直す)。snippet-completion.ts と同じく
 * 文字列とコメントを読み飛ばすだけで、**正規表現リテラルは読まない**。`/'/` のような
 * 引用符を含む正規表現があると、その後ろの文字列の内外を取り違える。
 */
function* tokens(source: string): Generator<Token> {
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index] as string;

    if (char === '"' || char === "'") {
      const end = endOfLineString(source, index);
      // 閉じていない文字列は、行末まで読み飛ばす (`'` 1 つで後ろ全部を文字列と
      // 読まない)。
      if (end.closed) yield { kind: "string", start: index, end: end.index };
      index = end.index;
      continue;
    }

    if (char === "`") {
      // テンプレートの中は読まない (`${ }` の入れ子も追わない)。閉じていなければ
      // 後ろは全部テンプレートの中で、拾うものは無い。
      const end = endOfTemplate(source, index);
      if (end === -1) return;
      index = end;
      continue;
    }

    if (char === "/") {
      const next = source[index + 1];
      if (next === "/") {
        const end = source.indexOf("\n", index + 2);
        if (end === -1) return;
        index = end;
        continue;
      }
      if (next === "*") {
        const end = source.indexOf("*/", index + 2);
        if (end === -1) return;
        index = end + 1;
        continue;
      }
    }

    // 識別子の頭。`1e5` の `e5` のような、語の途中からは読み始めない。
    if (
      IDENTIFIER_START.test(char) &&
      !IDENTIFIER_PART.test(source[index - 1] ?? "")
    ) {
      let end = index + 1;
      while (end < source.length && IDENTIFIER_PART.test(source[end] ?? "")) {
        end += 1;
      }
      const name = source.slice(index, end);

      let open = end;
      while (source[open] === " " || source[open] === "\t") open += 1;
      if (source[open] === "(") {
        yield {
          kind: "call",
          name,
          member: previousNonBlank(source, index) === ".",
          open,
        };
      }
      // 引数の中も読み続ける (`fill(color('#fff'))` の文字列を拾う)。
      index = end - 1;
    }
  }
}

/**
 * `'` か `"` で始まる文字列の終わり。`"` と `'` の文字列は行をまたがないので、閉じずに
 * 改行かファイルの終わりに来たら、そこ (の手前) で打ち切る。
 */
function endOfLineString(
  source: string,
  start: number
): { closed: boolean; index: number } {
  const quote = source[start];
  for (let index = start + 1; index < source.length; index += 1) {
    const char = source[index];
    // エスケープされた次の 1 文字は、引用符でも閉じにならない。
    if (char === "\\") index += 1;
    else if (char === quote) return { closed: true, index };
    else if (char === "\n") return { closed: false, index: index - 1 };
  }
  return { closed: false, index: source.length };
}

/** バッククォートで始まるテンプレートの、閉じのバッククォート。無ければ -1。 */
function endOfTemplate(source: string, start: number): number {
  for (let index = start + 1; index < source.length; index += 1) {
    const char = source[index];
    if (char === "\\") index += 1;
    else if (char === "`") return index;
  }
  return -1;
}

/** `index` より手前の、空白でない最後の 1 文字。 */
function previousNonBlank(source: string, index: number): string | null {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const char = source[cursor] as string;
    if (char.trim() !== "") return char;
  }
  return null;
}

/**
 * 数値の引数 1 つ。10 進の素の数だけ (`255`・`127.5`・`.5`)。
 *
 * 退けるもの: 符号 (`-1` は範囲の外)、指数 (`1e2`)、16 進 (`0xff`)、区切り (`1_0`)、
 * 頭の 0 (`010` は古い書き方の 8 進として読まれうる)、末尾の点 (`5.`)。
 */
const NUMBER = /^(?:(?:0|[1-9]\d*)(?:\.\d+)?|\.\d+)$/;

/** 色の数値の引数が取る範囲 (既定の `colorMode` の、各成分の上限)。 */
const CHANNEL_MAX = 255;

/** 引数の区切り。元の書き方 (`, ` か `,` か) を書き戻しで保つのに使う。 */
const SEPARATOR = /\s*,\s*/;

/** 数値を並べた引数の書き方。 */
interface ArgumentsFormat {
  readonly kind: "arguments";
  /** 引数の数。1 はグレー、2 はグレー + アルファ、3 は RGB、4 は RGBA。 */
  readonly count: number;
  readonly separator: string;
}

/**
 * `255, 120, 160` のような数値の並びを読む。色として読めなければ null。
 *
 * 引数の数は 1〜4 で、どれも 0〜255。変数や式・範囲の外の値・数の合わない並びは
 * 読まない (p5 は範囲の外を丸めて描くが、見本は書いてある値と違う色になる)。
 */
function parseArguments(
  text: string
): { color: Rgba; format: ArgumentsFormat } | null {
  const parts = text.split(",").map((part) => part.trim());
  if (parts.length < 1 || parts.length > 4) return null;
  if (!parts.every((part) => NUMBER.test(part))) return null;

  const values = parts.map(Number);
  if (values.some((value) => value > CHANNEL_MAX)) return null;

  const channel = (value: number) => value / CHANNEL_MAX;
  const [first, second, third, fourth] = values as [
    number,
    number?,
    number?,
    number?,
  ];
  const color: Rgba =
    values.length <= 2
      ? {
          red: channel(first),
          green: channel(first),
          blue: channel(first),
          alpha: second === undefined ? 1 : channel(second),
        }
      : {
          red: channel(first),
          green: channel(second ?? 0),
          blue: channel(third ?? 0),
          alpha: fourth === undefined ? 1 : channel(fourth),
        };

  return {
    color,
    format: {
      kind: "arguments",
      count: values.length,
      separator: SEPARATOR.exec(text)?.[0] ?? ", ",
    },
  };
}

/** 16 進の書き方。 */
interface HexFormat {
  readonly kind: "hex";
  /** 1 成分 1 桁 (`#fae`・`#fae8`) か。 */
  readonly short: boolean;
  /** アルファの桁を持つ (`#fae8`・`#ffaaee88`) か。 */
  readonly alpha: boolean;
  /** 英字を大文字で書いている (`#FFAAEE`) か。 */
  readonly upper: boolean;
}

/** `rgb()` / `hsl()` の書き方。 */
interface FunctionFormat {
  readonly kind: "rgb" | "hsl";
  /** アルファを持つ (`rgba(…)`・`hsla(…)`) か。 */
  readonly alpha: boolean;
  readonly separator: string;
}

type ColorFormat = ArgumentsFormat | HexFormat | FunctionFormat;

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** アルファ (0〜1)。`0.5`・`.5`・`1`・`1.0`。 */
const ALPHA = String.raw`((?:0|1)(?:\.\d+)?|\.\d+)`;
/** 0〜255 の整数 (範囲は読んだ後で確かめる)。 */
const BYTE = String.raw`(\d{1,3})`;
/** 小数を許す数 (色相と百分率)。 */
const DECIMAL = String.raw`(\d{1,3}(?:\.\d+)?)`;

/**
 * `rgb(255, 0, 0)` / `rgba(255, 0, 0, 0.5)`。名前とアルファの有無は対で読む
 * (`rgb` に 4 つ・`rgba` に 3 つは読まない)。
 */
const RGB_FUNCTION = new RegExp(
  String.raw`^(rgba?)\(\s*${BYTE}\s*,\s*${BYTE}\s*,\s*${BYTE}\s*(?:,\s*${ALPHA}\s*)?\)$`
);

/** `hsl(160, 100%, 50%)` / `hsla(160, 100%, 50%, 0.5)`。 */
const HSL_FUNCTION = new RegExp(
  String.raw`^(hsla?)\(\s*${DECIMAL}\s*,\s*${DECIMAL}%\s*,\s*${DECIMAL}%\s*(?:,\s*${ALPHA}\s*)?\)$`
);

/**
 * 文字列リテラルの中身を、CSS の色として読む。読めなければ null。
 *
 * 読むのは 16 進 (3・4・6・8 桁)・`rgb()`/`rgba()`・`hsl()`/`hsla()` の、カンマで
 * 区切る書き方だけ。p5 2 系は CSS の色の書き方をほぼ全部受けるが、色の名前 (`'red'`)・
 * 百分率の `rgb()`・空白で区切る新しい書き方は読まない (下の「書き戻し」で同じ形に
 * 戻せないものは出さない)。
 */
function parseCssColor(
  text: string
): { color: Rgba; format: HexFormat | FunctionFormat } | null {
  const hex = HEX.exec(text);
  if (hex !== null) {
    const digits = hex[1] as string;
    const short = digits.length <= 4;
    const size = short ? 1 : 2;
    const channels: number[] = [];
    for (let index = 0; index < digits.length; index += size) {
      const part = digits.slice(index, index + size);
      channels.push(parseInt(short ? part + part : part, 16) / CHANNEL_MAX);
    }
    const [red, green, blue, alpha] = channels as [
      number,
      number,
      number,
      number?,
    ];
    return {
      color: { red, green, blue, alpha: alpha ?? 1 },
      format: {
        kind: "hex",
        short,
        alpha: alpha !== undefined,
        upper: /[A-F]/.test(digits) && !/[a-f]/.test(digits),
      },
    };
  }

  const rgb = RGB_FUNCTION.exec(text);
  if (rgb !== null) {
    const [, name, r, g, b, a] = rgb as unknown as [
      string,
      string,
      string,
      string,
      string,
      string?,
    ];
    if ((name === "rgba") !== (a !== undefined)) return null;
    const bytes = [r, g, b].map(Number);
    const alpha = a === undefined ? 1 : Number(a);
    if (bytes.some((value) => value > CHANNEL_MAX) || alpha > 1) return null;
    const [red, green, blue] = bytes.map((value) => value / CHANNEL_MAX) as [
      number,
      number,
      number,
    ];
    return {
      color: { red, green, blue, alpha },
      format: {
        kind: "rgb",
        alpha: a !== undefined,
        separator: separatorOf(text),
      },
    };
  }

  const hsl = HSL_FUNCTION.exec(text);
  if (hsl !== null) {
    const [, name, h, s, l, a] = hsl as unknown as [
      string,
      string,
      string,
      string,
      string,
      string?,
    ];
    if ((name === "hsla") !== (a !== undefined)) return null;
    const hue = Number(h);
    const saturation = Number(s);
    const lightness = Number(l);
    const alpha = a === undefined ? 1 : Number(a);
    if (hue > 360 || saturation > 100 || lightness > 100 || alpha > 1) {
      return null;
    }
    return {
      color: {
        ...hslToRgb(hue, saturation / 100, lightness / 100),
        alpha,
      },
      format: {
        kind: "hsl",
        alpha: a !== undefined,
        separator: separatorOf(text),
      },
    };
  }

  return null;
}

/** `rgb()` / `hsl()` の中の区切り。 */
function separatorOf(text: string): string {
  return SEPARATOR.exec(text)?.[0] ?? ", ";
}

/**
 * そのソースが、既定と違う色の読み方に切り替えているか (`colorMode(HSB)` など)。
 *
 * 切り替えていると、`fill(255, 120, 160)` の数字は別の色 (色相・彩度・明度など) か、
 * 別の範囲 (`colorMode(RGB, 1)`) で読まれる。どこで切り替えたか・どの描画に効くかまで
 * 追うと読み違えるので、**作品のどこかで切り替えていれば数値には見本を出さない**。
 *
 * 既定と同じ読み方になる呼び出しだけを見逃す。
 *
 * - `colorMode()` — 今の値を返すだけ
 * - `colorMode(RGB)` — RGB の上限は前の値のまま (どこでも変えていなければ 255)
 * - `colorMode(RGB, 255)` / `colorMode(RGB, 255, 255, 255)` / 4 つとも 255
 *
 * `p.colorMode(p.HSB)` (instance mode) と `pg.colorMode(…)` (`createGraphics`) も
 * 切り替えと読む。コメントと文字列の中は読まない。
 */
export function usesCustomColorMode(source: string): boolean {
  for (const token of tokens(source)) {
    if (token.kind !== "call" || token.name !== "colorMode") continue;
    const close = source.indexOf(")", token.open + 1);
    // 閉じていない呼び出しは、書いている途中。どう読まれるか分からない。
    if (close === -1) return true;
    const args = source.slice(token.open + 1, close).replace(/\s+/g, "");
    if (!DEFAULT_COLOR_MODE.test(args)) return true;
  }
  return false;
}

/** 既定と同じ読み方になる `colorMode` の引数 (空白を除いたもの)。 */
const DEFAULT_COLOR_MODE =
  /^(?:(?:[A-Za-z_$][\w$]*\.)?RGB(?:,255|(?:,255){3,4})?)?$/;

/**
 * ソースの中の色の値を、書かれた順に返す。
 *
 * - **文字列**: 中身が丸ごと CSS の色の文字列リテラル。どの関数の引数か、そもそも
 *   引数かは問わない (`const palette = ['#e63946', …]` にも出す)。色空間に依らずに
 *   色が決まるので、`colorMode` を切り替えた作品でも出す。エスケープを含む文字列と
 *   テンプレートには出さない
 * - **数値**: `COLOR_FUNCTIONS` の呼び出しで、引数が 1〜4 個の数値リテラルだけで
 *   できていて、1 行に収まっているとき。`numeric` が false なら出さない
 *   (`usesCustomColorMode`)
 *
 * 数値は**メンバとしての呼び出し** (`p.fill(…)`・`pg.fill(…)`) には出さない。
 * 配列の `fill` (`new Array(3).fill(0)`) と見分けが付かず、`createGraphics` の
 * 描画面は自分の `colorMode` を持つ。instance mode の作品で数値に見本が出ないのは
 * これを受け入れた結果。
 */
export function findColorLiterals(
  source: string,
  options: { readonly numeric: boolean }
): ColorLiteral[] {
  const found: ColorLiteral[] = [];

  for (const token of tokens(source)) {
    if (token.kind === "string") {
      const start = token.start + 1;
      const text = source.slice(start, token.end);
      if (text.includes("\\")) continue;
      const parsed = parseCssColor(text);
      if (parsed !== null) {
        found.push({ start, end: token.end, color: parsed.color });
      }
      continue;
    }

    if (!options.numeric || token.member) continue;
    if (!COLOR_FUNCTIONS.includes(token.name)) continue;

    const close = source.indexOf(")", token.open + 1);
    if (close === -1) continue;
    const inner = source.slice(token.open + 1, close);
    // 数と区切りのほかが混ざっていれば (変数・式・コメント・改行) 読まない。
    if (!/^[\d., \t]*$/.test(inner)) continue;
    const parsed = parseArguments(inner);
    if (parsed === null) continue;

    const leading = inner.length - inner.trimStart().length;
    const trailing = inner.length - inner.trimEnd().length;
    found.push({
      start: token.open + 1 + leading,
      end: close - trailing,
      color: parsed.color,
    });
  }

  return found;
}

/**
 * 色の値として書かれた文字列 (`findColorLiterals` の範囲の中身) を読む。
 * 数値の並び (`255, 0, 0`) と CSS の色 (`#ff0000`) のどちらも受ける。
 */
function parseColorText(
  text: string
): { color: Rgba; format: ColorFormat } | null {
  return parseCssColor(text) ?? parseArguments(text);
}

/** 0〜1 の成分を 0〜255 の整数にする。 */
function toByte(component: number): number {
  return Math.min(
    CHANNEL_MAX,
    Math.max(0, Math.round(component * CHANNEL_MAX))
  );
}

/** 2 つの色が、0〜255 の整数に丸めたところで同じか。 */
function sameColor(a: Rgba, b: Rgba): boolean {
  return (
    toByte(a.red) === toByte(b.red) &&
    toByte(a.green) === toByte(b.green) &&
    toByte(a.blue) === toByte(b.blue) &&
    toByte(a.alpha) === toByte(b.alpha)
  );
}

/**
 * ピッカーで選んだ色を、元の書き方 (`original`) に合わせて書く。元が色として
 * 読めなければ null。
 *
 * - **元と同じ色なら、元の文字をそのまま返す。** ピッカーは開いただけでは書き換えない
 *   が、見出しを押すと今の色を書き戻す。そこで `127.5` が `128` に、`#FAE` が `#ffaaee`
 *   に化けないようにする。比べるのは 0〜255 の整数に丸めたところ (ピッカーが持つ精度)
 * - 数値は数値で。グレー (引数 1 つか 2 つ) は、選んだ色もグレーならグレーのまま、
 *   色が付いたら RGB に広げる。RGB を、選んだ色がグレーだからと縮めはしない
 * - 16 進は 16 進で。1 成分 1 桁の短い形・大文字は、その形で書ける色なら保つ
 * - `rgb()` は `rgb()` で、`hsl()` は `hsl()` で
 * - アルファは、元が持っていれば必ず書き、持っていなければ不透明でないときだけ足す
 * - 数値の成分は整数に丸める (ピッカーの精度は 0〜255 の整数)
 */
export function colorPresentation(
  original: string,
  color: Rgba
): string | null {
  const parsed = parseColorText(original);
  if (parsed === null) return null;
  if (sameColor(parsed.color, color)) return original;
  return formatColor(color, parsed.format);
}

function formatColor(color: Rgba, format: ColorFormat): string {
  const red = toByte(color.red);
  const green = toByte(color.green);
  const blue = toByte(color.blue);
  const alpha = toByte(color.alpha);
  const opaque = alpha === CHANNEL_MAX;

  switch (format.kind) {
    case "arguments": {
      const gray = red === green && green === blue;
      const grayForm = format.count <= 2 && gray;
      const withAlpha = format.count === 2 || format.count === 4 || !opaque;
      const values = grayForm ? [red] : [red, green, blue];
      if (withAlpha) values.push(alpha);
      return values.join(format.separator);
    }
    case "hex": {
      const channels = [red, green, blue];
      if (format.alpha || !opaque) channels.push(alpha);
      const short = format.short && channels.every((value) => value % 17 === 0);
      const digits = channels
        .map((value) =>
          short
            ? (value / 17).toString(16)
            : value.toString(16).padStart(2, "0")
        )
        .join("");
      return `#${format.upper ? digits.toUpperCase() : digits}`;
    }
    case "rgb": {
      const values = [red, green, blue].map(String);
      const withAlpha = format.alpha || !opaque;
      if (withAlpha) values.push(formatAlpha(color.alpha));
      return `${withAlpha ? "rgba" : "rgb"}(${values.join(format.separator)})`;
    }
    case "hsl": {
      const { hue, saturation, lightness } = rgbToHsl(color);
      const values = [
        String(Math.round(hue)),
        `${Math.round(saturation * 100)}%`,
        `${Math.round(lightness * 100)}%`,
      ];
      const withAlpha = format.alpha || !opaque;
      if (withAlpha) values.push(formatAlpha(color.alpha));
      return `${withAlpha ? "hsla" : "hsl"}(${values.join(format.separator)})`;
    }
  }
}

/** CSS のアルファ (0〜1) を小数 2 桁までで書く (`0.5`・`0.25`・`1`)。 */
function formatAlpha(alpha: number): string {
  return String(Math.round(Math.min(1, Math.max(0, alpha)) * 100) / 100);
}

/** HSL (色相は 0〜360、彩度・明度は 0〜1) を RGB (各 0〜1) にする。 */
function hslToRgb(
  hue: number,
  saturation: number,
  lightness: number
): Omit<Rgba, "alpha"> {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const component = (offset: number) => {
    const k = (offset + hue / 30) % 12;
    return lightness - (chroma / 2) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return { red: component(0), green: component(8), blue: component(4) };
}

/** RGB (各 0〜1) を HSL (色相は 0〜360、彩度・明度は 0〜1) にする。 */
function rgbToHsl(color: Rgba): {
  hue: number;
  saturation: number;
  lightness: number;
} {
  const { red, green, blue } = color;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const lightness = (max + min) / 2;
  const delta = max - min;
  if (delta === 0) return { hue: 0, saturation: 0, lightness };

  const saturation = delta / (1 - Math.abs(2 * lightness - 1));
  let hue: number;
  if (max === red) hue = ((green - blue) / delta) % 6;
  else if (max === green) hue = (blue - red) / delta + 2;
  else hue = (red - green) / delta + 4;
  hue *= 60;
  if (hue < 0) hue += 360;
  return { hue, saturation, lightness };
}
