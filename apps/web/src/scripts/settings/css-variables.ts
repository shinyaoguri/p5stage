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

import { cardBaseFor } from "../editor/themes";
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
 * 札の上の文字のトークン。札の地 (`cardBaseFor`) の反対側。既定テーマはサイトの
 * 文字色 (明なら墨、暗なら白) に従い、ほかのテーマは墨の札の上なので紙にする。
 */
function cardTextFor(theme: string): "--fg" | "--paper" {
  return cardBaseFor(theme) === "--bg" ? "--fg" : "--paper";
}

/**
 * カーソルと現在行の色。**既定のまま (白) なら札の上の文字色に合わせる** (ADR 0070)。
 * 明のときに白のカーソルが紙の札の上で消えないようにする。手で選んだ色はそのまま使う。
 */
function cardColor(
  hex: string,
  fallback: string,
  theme: string,
  alpha: number
): string {
  return hex.toLowerCase() === fallback.toLowerCase()
    ? mixVar(cardTextFor(theme), alpha)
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
     * 文字の下に敷く札 (ADR 0068)。地の色はサイトの `--bg` から引き (明なら紙、暗なら墨 —
     * ADR 0070)、濃さだけを設定で決める。既定テーマ以外は暗い札で読む配色なので、
     * 明暗に関係なく墨 (`--ink`) にする (`cardBaseFor`)。`transparent` と混ぜると地の
     * 不透明度だけが下がる。割合は丸めて渡す (0.8 * 100 は 80.00000000000001 になる)。
     */
    "--editor-card-bg": mixVar(
      cardBaseFor(settings.editorTheme),
      settings.cardOpacity
    ),

    // カーソルの幅は CSS に出さない (Monaco 側のオプションで持つ)。
    "--editor-cursor-bg": cardColor(
      settings.cursorColor,
      SETTING_DEFS.cursorColor.default,
      settings.editorTheme,
      settings.cursorOpacity
    ),

    "--editor-selection-bg": mixVar(
      cardTextFor(settings.editorTheme),
      settings.selectionOpacity
    ),

    "--editor-current-line-bg": cardColor(
      settings.currentLineColor,
      SETTING_DEFS.currentLineColor.default,
      settings.editorTheme,
      settings.currentLineOpacity
    ),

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
