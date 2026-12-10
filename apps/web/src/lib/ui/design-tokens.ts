/**
 * 見本帳 (`/design` — #571) が並べるデザイントークンを `styles/tokens.css` から読む。
 *
 * **値を写さない**: 見本帳に値を書き写すと、トークンを変えたときに片方だけが古くなる。
 * ページはビルド時に tokens.css の文字列を受け取り、ここで宣言を拾う。
 *
 * - 暗 (墨) の値は `:root`、明の値は `:root[data-scheme="light"]` の塊から読む (ADR 0070)
 * - 宣言と同じ行の末尾のコメント (`--bg: #0b0b0c; /* 地 (墨) *\/`) は役割の説明として持つ
 */

export type TokenGroup = "color" | "text" | "size" | "line" | "tile" | "motion";

export interface DesignToken {
  /** `--` を除いた名前。 */
  readonly name: string;
  /** 暗 (墨) の値。 */
  readonly value: string;
  /** 明の値。明で宣言し直さないトークン (色以外) は null。 */
  readonly light: string | null;
  /** 宣言と同じ行の末尾のコメント。無ければ null。 */
  readonly note: string | null;
  readonly group: TokenGroup;
}

const HEX = /^#[0-9a-f]{6}$/i;

/** 中括弧の対応をたどって、`selector {` の中身 (中括弧の内側) を取り出す。 */
export function cssBlock(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) return "";
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
  }
  return "";
}

interface Declaration {
  readonly name: string;
  readonly value: string;
  readonly note: string | null;
}

/** 塊の中のカスタムプロパティの宣言を、書いた順に拾う (1 行に 1 つ)。 */
function declarations(block: string): Declaration[] {
  const found: Declaration[] = [];
  for (const [, name, value, note] of block.matchAll(
    /^\s*--([a-z0-9-]+):\s*([^;]+);[ \t]*(?:\/\*\s*(.*?)\s*\*\/)?[ \t]*$/gim
  )) {
    found.push({ name: name!, value: value!.trim(), note: note ?? null });
  }
  return found;
}

/** 名前と値から、見本帳のどの節に並べるかを決める。 */
export function tokenGroup(name: string, value: string): TokenGroup {
  if (HEX.test(value)) return "color";
  if (name.startsWith("text-")) return "text";
  if (name.startsWith("tile-")) return "tile";
  if (name.startsWith("dur-") || name.startsWith("ease-")) return "motion";
  if (
    name === "stroke" ||
    name === "stroke-rule" ||
    name === "cross" ||
    name.startsWith("focus-")
  ) {
    return "line";
  }
  return "size";
}

/** tokens.css の文字列から、`:root` に宣言されたトークンを書いた順に読む。 */
export function readDesignTokens(css: string): DesignToken[] {
  const light = new Map(
    declarations(cssBlock(css, ':root[data-scheme="light"]')).map((d) => [
      d.name,
      d.value,
    ])
  );
  return declarations(cssBlock(css, ":root")).map((d) => ({
    ...d,
    light: light.get(d.name) ?? null,
    group: tokenGroup(d.name, d.value),
  }));
}

/** WCAG 2.x の相対輝度 (`#rrggbb`)。 */
function luminance(hex: string): number {
  const channel = (offset: number) => {
    const c = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** 2 色のコントラスト比 (WCAG 2.x)。`#rrggbb` でなければ null。 */
export function contrastRatio(a: string, b: string): number | null {
  if (!HEX.test(a) || !HEX.test(b)) return null;
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}
