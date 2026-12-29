/**
 * 透過エディタのテーマ。
 *
 * 実行キャンバスの上にコードを重ねる (要件 3.1) ため、どのテーマでも
 * `editor.background` は完全な透明で固定し、変えるのは構文色だけにする。
 * 文字には反対側の色の影を付けて作品の上で読ませる (styles/editor-overlay.css・ADR 0076)。
 * 既定テーマはサイトの配色に合わせたもの、ほかのパレットは移植元 canvastage の配色を
 * そのまま引き継いだもの。
 *
 * 既定の配色はサイトのテーマに従う (ADR 1298)。地の色の影の上で読めるように構文色を
 * 寄せ、地が明るければ `PAPER_PALETTE` (`LIGHT_THEME_NAME`) を元にする。ほかの配色は暗い影で
 * 読むので、サイトのテーマによらず影を墨 (`--ink`) のまま付ける (`shadowBaseFor`)。
 */

import type { Localized } from "@p5stage/shared";
import type { editor } from "monaco-editor";

import { readableOn, type ColorScheme, type Ground } from "../../lib/theme";
import { mix } from "../../lib/ui/color";

/** テーマ 1 つ分の構文色。`#` は付けない (Monaco のトークン色は RRGGBB 文字列)。 */
export interface ThemePalette {
  readonly comment: string;
  readonly keyword: string;
  readonly string: string;
  readonly number: string;
  readonly type: string;
  readonly function: string;
  readonly variable: string;
  readonly constant: string;
  /** 未指定なら Monokai 系の既定色。 */
  readonly foreground?: string;
  /** カーソル行の色。CSS 側で上書きするので実質は保険。 */
  readonly lineHighlight?: string;
}

/**
 * 既定テーマのコメントと行番号の色 (ADR 0068)。
 *
 * サイトの `--muted` (#9b9b95) より一段明るい。札を敷いていた頃 (ADR 0069) に、80% の札を
 * 真っ白な作品に重ねても 4.5:1 を保つ色として選んだ。影の色 (墨) の上でも 4.5:1 以上ある
 * ことを test/editor-code-contrast.test.ts が縛る。
 */
export const CODE_MUTED = "AAAAA4";

/** 全テーマ共通の色 (墨の影)。背景の透明はここで担保する。 */
const TRANSPARENT_COLORS: Readonly<Record<string, string>> = {
  "editor.background": "#00000000",
  // `editor.json` で出したミニマップも、作品を塗りつぶさない。決めないと黒い帯になる。
  "minimap.background": "#00000000",
  // 行番号は本文と同じ墨の影で読ませるので、テーマを問わず影の上で読める色にそろえる。
  "editorLineNumber.foreground": `#${CODE_MUTED}`,
  "editorLineNumber.activeForeground": "#F2F2EE",
  "editor.lineHighlightBackground": "#ffffff08",
  "editor.lineHighlightBorder": "#00000000",
  // インデントガイドは既定が薄すぎてスケッチの上では見えない。
  "editorIndentGuide.background1": "#ffffff20",
  "editorIndentGuide.activeBackground1": "#ffffff45",
};

/**
 * 紙の影のコメントと行番号の色 (ADR 0070)。影の色 (紙) の上で 4.5:1 を保つ。
 * test/editor-code-contrast.test.ts が縛る。
 */
export const PAPER_CODE_MUTED = "4A4A45";

/** 紙の影の共通の色。墨の影の白の半透明を、墨の半透明に置き換える。 */
const PAPER_COLORS: Readonly<Record<string, string>> = {
  ...TRANSPARENT_COLORS,
  "editorLineNumber.foreground": `#${PAPER_CODE_MUTED}`,
  "editorLineNumber.activeForeground": "#0B0B0C",
  "editor.lineHighlightBackground": "#0b0b0c08",
  "editorIndentGuide.background1": "#0b0b0c20",
  "editorIndentGuide.activeBackground1": "#0b0b0c45",
};

/**
 * 既定テーマの名前。
 *
 * 保存済みの設定がこの名前を持っているので、配色を差し替えても名前は変えない
 * (vs-dark の色をそのまま載せていた頃からの名前)。
 */
export const DEFAULT_THEME_NAME = "transparent-dark";

/** パレットから Monaco のテーマ定義を作る。`light` は紙の影で読ませる配色。 */
export function createThemeData(
  palette: ThemePalette,
  scheme: ColorScheme = "dark"
): editor.IStandaloneThemeData {
  return {
    base: scheme === "light" ? "vs" : "vs-dark",
    inherit: true,
    rules: [
      { token: "comment", foreground: palette.comment, fontStyle: "italic" },
      { token: "keyword", foreground: palette.keyword },
      { token: "string", foreground: palette.string },
      { token: "number", foreground: palette.number },
      { token: "type", foreground: palette.type, fontStyle: "italic" },
      { token: "function", foreground: palette.function },
      { token: "variable", foreground: palette.variable },
      { token: "constant", foreground: palette.constant },
    ],
    colors: {
      ...(scheme === "light" ? PAPER_COLORS : TRANSPARENT_COLORS),
      "editor.foreground": `#${palette.foreground ?? "F8F8F2"}`,
      ...(palette.lineHighlight === undefined
        ? {}
        : { "editor.lineHighlightBackground": palette.lineHighlight }),
    },
  };
}

/**
 * 既定テーマの配色 (ADR 0068)。
 *
 * 主色 (#3df5d6 — 操作・選択中)・ライブ (#ffc24b)・危険 (#ff6b5e) と取り違えない
 * 色相に寄せる。前景・関数・変数はサイトの文字色 `--fg` と同じ。どの色も、影の色 (墨) の
 * 上で 4.5:1 を保つ (test/editor-code-contrast.test.ts)。
 */
export const INK_PALETTE: ThemePalette = {
  comment: CODE_MUTED,
  keyword: "C7B8FF",
  string: "B8E07A",
  number: "8EC5FF",
  type: "FFA8D2",
  function: "F2F2EE",
  variable: "F2F2EE",
  constant: "8EC5FF",
  foreground: "F2F2EE",
};

/**
 * 既定テーマの明の版の名前。保存値には出てこない (設定は `DEFAULT_THEME_NAME` のまま、
 * 明のときにだけ `resolveThemeName` がこちらへ読み替える)。
 */
export const LIGHT_THEME_NAME = "transparent-light";

/**
 * 紙の影で読ませる既定テーマの配色 (ADR 0070)。色相は `INK_PALETTE` にそろえて暗く寄せる。
 * どの色も、影の色 (紙) の上で 4.5:1 を保つ (test/editor-code-contrast.test.ts)。
 */
export const PAPER_PALETTE: ThemePalette = {
  comment: PAPER_CODE_MUTED,
  keyword: "5A2FB8",
  string: "2A5A00",
  number: "0A4B87",
  type: "8F1A54",
  function: "0B0B0C",
  variable: "0B0B0C",
  constant: "0A4B87",
  foreground: "0B0B0C",
};

/**
 * サイトのテーマに合わせた既定の配色 (ADR 1298)。構文の色相は保ち、影になる地の上で
 * 読めるところまで寄せる。前景・関数・変数はサイトの文字の色にする。
 */
export function siteThemeData(ground: Ground): editor.IStandaloneThemeData {
  const palette = ground.scheme === "light" ? PAPER_PALETTE : INK_PALETTE;
  const on = (color: string) => readableOn(`#${color}`, ground).slice(1);
  const fg = ground.fg.slice(1);
  const comment = on(palette.comment);
  const data = createThemeData(
    {
      comment,
      keyword: on(palette.keyword),
      string: on(palette.string),
      number: on(palette.number),
      type: on(palette.type),
      function: fg,
      variable: fg,
      constant: on(palette.constant),
      foreground: fg,
    },
    ground.scheme
  );
  return {
    ...data,
    colors: {
      ...data.colors,
      "editorLineNumber.foreground": `#${comment}`,
      "editorLineNumber.activeForeground": ground.fg,
    },
  };
}

/**
 * 設定のテーマ名と、いま見えている明暗から、Monaco に当てるテーマ名を決める。
 * 明に読み替えるのは既定テーマだけ (ほかのテーマは墨の影で読む配色)。
 */
export function resolveThemeName(name: string, scheme: ColorScheme): string {
  return name === DEFAULT_THEME_NAME && scheme === "light"
    ? LIGHT_THEME_NAME
    : name;
}

/**
 * 文字の影にするトークン。既定テーマはサイトの地 (`--bg` — 明なら紙、暗なら墨) に従い、
 * ほかのテーマは明暗に関係なく墨 (`--ink`) にする。
 */
export function shadowBaseFor(name: string): "--bg" | "--ink" {
  return name === DEFAULT_THEME_NAME ? "--bg" : "--ink";
}

/**
 * コードの配色が前提にしている地と本文の色 (ADR 1276)。`shadowBaseFor` と同じ決め方で、
 * 既定テーマはサイトの地、ほかは墨の地にする。
 */
export function codeGroundFor(name: string, site: Ground): Ground {
  return name === DEFAULT_THEME_NAME
    ? site
    : {
        scheme: "dark",
        bg: "#0b0b0c",
        fg: `#${(PALETTES[name]?.foreground ?? "F8F8F2").toLowerCase()}`,
      };
}

/** コード例に付ける色 (資料のタブ)。名前は `--syntax-<名前>` として渡す。 */
export const SYNTAX_COLORS = [
  "comment",
  "keyword",
  "string",
  "number",
  "type",
] as const;

/**
 * 右のパネルの中のコードの色 (#1378)。選んでいる配色の色相を保ち、パネルの地で読めるところまで
 * 寄せる。パネルの地はサイトのテーマに従い (`--tool-ground`)、作品が透ける分だけ読みにくくなるので、
 * いちばん不利な作品 (暗い地なら真っ白、明るい地なら真っ黒) の上で測る。
 */
export function syntaxColorsFor(
  name: string,
  site: Ground
): Record<(typeof SYNTAX_COLORS)[number], string> {
  const palette =
    PALETTES[name] ?? (site.scheme === "light" ? PAPER_PALETTE : INK_PALETTE);
  const bg = mix(
    site.bg,
    site.scheme === "light" ? "#000000" : "#ffffff",
    1 - TOOL_GROUND
  );
  const color = (key: (typeof SYNTAX_COLORS)[number]) =>
    readableOn(`#${palette[key]}`.toLowerCase(), { scheme: site.scheme, bg });
  return {
    comment: color("comment"),
    keyword: color("keyword"),
    string: color("string"),
    number: color("number"),
    type: color("type"),
  };
}

/** `--tool-ground` (styles/editor-tools.css) の濃さ。 */
export const TOOL_GROUND = 0.76;

/** テーマ名 → パレット。設定パネル (1-5) はここを一覧の元にする。 */
export const PALETTES: Readonly<Record<string, ThemePalette>> = {
  monokai: {
    comment: "75715E",
    keyword: "F92672",
    string: "E6DB74",
    number: "AE81FF",
    type: "66D9EF",
    function: "A6E22E",
    variable: "F8F8F2",
    constant: "AE81FF",
  },
  dracula: {
    comment: "6272A4",
    keyword: "FF79C6",
    string: "F1FA8C",
    number: "BD93F9",
    type: "8BE9FD",
    function: "50FA7B",
    variable: "F8F8F2",
    constant: "BD93F9",
  },
  "github-dark": {
    comment: "8B949E",
    keyword: "FF7B72",
    string: "A5D6FF",
    number: "79C0FF",
    type: "FFA657",
    function: "D2A8FF",
    variable: "C9D1D9",
    constant: "79C0FF",
    foreground: "C9D1D9",
  },
  nord: {
    comment: "616E88",
    keyword: "81A1C1",
    string: "A3BE8C",
    number: "B48EAD",
    type: "8FBCBB",
    function: "88C0D0",
    variable: "D8DEE9",
    constant: "B48EAD",
    foreground: "D8DEE9",
  },
  solarized: {
    comment: "586E75",
    keyword: "859900",
    string: "2AA198",
    number: "D33682",
    type: "B58900",
    function: "268BD2",
    variable: "839496",
    constant: "CB4B16",
    foreground: "839496",
  },
  "one-dark": {
    comment: "5C6370",
    keyword: "C678DD",
    string: "98C379",
    number: "D19A66",
    type: "E5C07B",
    function: "61AFEF",
    variable: "E06C75",
    constant: "D19A66",
    foreground: "ABB2BF",
  },
  cyberpunk: {
    comment: "6A6A8E",
    keyword: "FF2A6D",
    string: "05D9E8",
    number: "D1F7FF",
    type: "FF6AC1",
    function: "01FFC3",
    variable: "FCEE0A",
    constant: "FF9F1C",
    foreground: "D1F7FF",
    lineHighlight: "#ff2a6d10",
  },
};

/**
 * 設定パネルに出す選択肢 (既定テーマを先頭に置く)。
 *
 * ラベルは配色の通称なので訳さない。既定テーマだけは通称を持たないので、サイトの
 * テーマに従うことを名前にする。
 */
export const THEME_OPTIONS: readonly {
  readonly value: string;
  readonly label: Localized;
}[] = [
  {
    value: DEFAULT_THEME_NAME,
    label: { en: "Match the site", ja: "サイトに合わせる" },
  },
  { value: "monokai", label: { en: "Monokai", ja: "Monokai" } },
  { value: "dracula", label: { en: "Dracula", ja: "Dracula" } },
  { value: "github-dark", label: { en: "GitHub Dark", ja: "GitHub Dark" } },
  { value: "nord", label: { en: "Nord", ja: "Nord" } },
  { value: "solarized", label: { en: "Solarized", ja: "Solarized" } },
  { value: "one-dark", label: { en: "One Dark", ja: "One Dark" } },
  { value: "cyberpunk", label: { en: "Cyberpunk", ja: "Cyberpunk" } },
];

/** 選べるテーマ名の一覧 (既定テーマを先頭に置く)。 */
export const THEME_NAMES: readonly string[] = [
  DEFAULT_THEME_NAME,
  ...Object.keys(PALETTES),
];
