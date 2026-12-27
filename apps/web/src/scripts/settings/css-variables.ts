/**
 * 設定 → 透過エディタの CSS 変数。
 *
 * 変数の定義は styles/editor-overlay.css の `:root` にあり、ここはその値を
 * 差し替える。Monaco が自前で持つ見た目 (フォント・折り返しなど) は
 * editor-options.ts が担当し、こちらは **CSS でしか触れない層** だけを持つ。
 *
 * 不透明度を含む色は JS 側で完全な色文字列に組み立てる。CSS のミニファイアは
 * `rgba(r, g, b, var(--x))` のように色関数の中に `var()` を入れた宣言を無効と
 * みなして落とすことがあり、変数を分けると本番だけ色が消える (canvastage の知見)。
 */

import { shadowBaseFor } from "../editor/themes";
import { SETTING_DEFS, type EditorSettings } from "./definitions";

/** `#rrggbb` と不透明度から `rgb(r g b / a)` を作る。色は検証済みの前提。 */
function withAlpha(hex: string, alpha: number): string {
  const value = Number.parseInt(hex.slice(1), 16);
  const r = (value >> 16) & 0xff;
  const g = (value >> 8) & 0xff;
  const b = value & 0xff;
  return `rgb(${r} ${g} ${b} / ${alpha})`;
}

/** CSS 変数の色を不透明度つきで混ぜる (`color-mix` の中の `var()` はミニファイアに消されない)。 */
function mixVar(token: string, alpha: number): string {
  return `color-mix(in srgb, var(${token}) ${Math.round(alpha * 100)}%, transparent)`;
}

/**
 * 文字の影。同じ影を 2 重に重ねる。ぼかし 0 なら影を付けない。
 *
 * 地の色 (`--bg`) の影には、ぼかしの手前に縁 (`--code-shadow-edge` — #598) を敷く。明 (紙) の
 * ときだけ 1px の影が入って文字の縁を締め、暗 (墨) では色の無い影で何も変わらない
 * (値は styles/tokens.css が明暗ごとに持つ)。墨 (`--ink`) の影は明暗で変わらないので敷かない。
 */
function textShadowFor(token: string, blur: number): string {
  if (blur <= 0) return "none";
  const layer = `0 0 ${blur}px var(${token})`;
  const blurred = `${layer}, ${layer}`;
  return token === "--bg" ? `var(--code-shadow-edge), ${blurred}` : blurred;
}

/**
 * コードの文字のトークン。影の色 (`shadowBaseFor`) の反対側。既定テーマはサイトの
 * 文字色 (明なら墨、暗なら白) に従い、ほかのテーマは墨の影に載る明るい文字なので紙にする。
 */
function codeTextFor(theme: string): "--fg" | "--paper" {
  return shadowBaseFor(theme) === "--bg" ? "--fg" : "--paper";
}

/**
 * カーソル・選択範囲・現在行の色。**既定のまま (白) ならコードの文字色に合わせる** (ADR 0070)。
 * 明のときに白のカーソルが明るい作品の上で消えないようにする。手で選んだ色はそのまま使う。
 */
function codeColor(
  hex: string,
  fallback: string,
  token: string,
  alpha: number
): string {
  return hex.toLowerCase() === fallback.toLowerCase()
    ? mixVar(token, alpha)
    : withAlpha(hex, alpha);
}

/**
 * 当てるべき CSS 変数の一覧。
 *
 * DOM を触らないので、値の組み立て (合成した色・単位) をブラウザ無しで確かめられる。
 */
export function cssVariablesFor(
  settings: EditorSettings
): Record<string, string> {
  const text = codeTextFor(settings.editorTheme);
  const cursor = (token: string) =>
    codeColor(
      settings.cursorColor,
      SETTING_DEFS.cursorColor.default,
      token,
      settings.cursorOpacity
    );
  const currentLine = (token: string) =>
    codeColor(
      settings.currentLineColor,
      SETTING_DEFS.currentLineColor.default,
      token,
      settings.currentLineOpacity
    );
  const selection = (token: string) =>
    codeColor(
      settings.selectionColor,
      SETTING_DEFS.selectionColor.default,
      token,
      settings.selectionOpacity
    );

  return {
    /*
     * 書体。Monaco へは editor-options.ts が直接渡すが、**エディタの周りにも
     * 同じ書体で並ぶものがある** — ファイルタブ・作品の名前・コンソール・トースト。
     * canvastage も同じ使い分けで、設定パネルやボタンだけは固定の
     * `--ui-font-family` に留める (書体を変えるたびに操作系の幅が動くと、
     * 見た目を見ながらの調整ができない)。
     */
    "--editor-font-family": settings.fontFamily,

    /*
     * 文字の影 (ADR 0076)。色はサイトの `--bg` から引き (明なら紙、暗なら墨 — ADR 0070)、
     * ぼかしだけを設定で決める。既定テーマ以外は暗い影で読む配色なので、明暗に関係なく
     * 墨 (`--ink`) にする (`shadowBaseFor`)。同じ影を 2 重に重ね、ぼかしを広げずに濃くする。
     * ぼかし 0 は影なし (`none`)。
     */
    "--editor-text-shadow": textShadowFor(
      shadowBaseFor(settings.editorTheme),
      settings.textShadowBlur
    ),

    "--editor-code-opacity": `${settings.codeOpacity}`,
    "--editor-line-number-opacity": `${settings.lineNumberOpacity}`,
    // 狭い画面では使わない (editor-chrome.css)。
    "--editor-edge-padding": `${settings.edgePadding}px`,

    // カーソルの幅は CSS に出さない (Monaco 側のオプションで持つ)。
    "--editor-cursor-bg": cursor(text),
    "--editor-selection-bg": selection(text),
    "--editor-current-line-bg": currentLine(text),

    // 作品の明るさに合わせるとき (ADR 1276)。明るい文字の側と暗い文字の側。
    "--editor-cursor-light": cursor("--paper"),
    "--editor-cursor-dark": cursor("--ink"),
    "--editor-selection-light": selection("--paper"),
    "--editor-selection-dark": selection("--ink"),
    "--editor-current-line-light": currentLine("--paper"),
    "--editor-current-line-dark": currentLine("--ink"),

    // 分割表示でエディタ側が占める幅 (ADR 0032)。重ね表示の間も書いておく
    // (切り替えた瞬間に前の比率で並ぶように)。
    "--split-ratio": `${settings.splitRatio}`,
  };
}

/** CSS 変数を当てる。既定と同じ値でも書き込む (前の設定を確実に上書きするため)。 */
export function applyCssVariables(
  settings: EditorSettings,
  root: HTMLElement = document.documentElement
): void {
  for (const [name, value] of Object.entries(cssVariablesFor(settings))) {
    root.style.setProperty(name, value);
  }
}
