/**
 * サイトの明暗 (#482 / ADR 0070)。DOM に触らない部分だけを置く (単体テストのため)。
 * 切り替えの組み立ては scripts/ui/color-scheme.ts、描画前に当てるのは BaseLayout の
 * インラインスクリプト。
 *
 * 選べるのは「端末に従う / 明 / 暗」の 3 つで、既定は端末に従う。選んだ値は端末ごとに
 * `localStorage` に覚える (一覧の大きさ = lib/sketches/grid-size.ts と同じ作り)。
 * アカウントには保存しない。HTML は共有キャッシュに載るので、閲覧者ごとに変えない。
 *
 * 色そのものは styles/tokens.css が持つ。ここが決めるのは `<html data-scheme>` に
 * 何を当てるかだけで、`system` のときは属性を外し、メディアクエリに任せる。
 */

export const COLOR_SCHEMES = ["system", "light", "dark"] as const;

export type ColorSchemeChoice = (typeof COLOR_SCHEMES)[number];

/** 実際に見えている明暗。`system` を端末の設定で解いたもの。 */
export type ResolvedColorScheme = Exclude<ColorSchemeChoice, "system">;

export const DEFAULT_COLOR_SCHEME: ColorSchemeChoice = "system";

/** `localStorage` のキー。 */
export const COLOR_SCHEME_STORAGE_KEY = "p5stage:color-scheme";

/**
 * 切り替えたときに `window` へ流すイベントの名前。`detail` は `ResolvedColorScheme`。
 * CSS 変数を読めないもの (エディタの Monaco のテーマ) が当て直すために拾う。
 */
export const COLOR_SCHEME_CHANGE_EVENT = "p5stage:color-scheme-change";

/** 切り替えに出す名前。並びはメニューの順。 */
export const COLOR_SCHEME_LABELS: Readonly<Record<ColorSchemeChoice, string>> =
  {
    system: "端末に従う",
    light: "ライト",
    dark: "ダーク",
  };

export function isColorSchemeChoice(
  value: unknown
): value is ColorSchemeChoice {
  return (
    typeof value === "string" &&
    (COLOR_SCHEMES as readonly string[]).includes(value)
  );
}

/**
 * 覚えた値から選択を決める。正しい値のときだけ採る (古い値や手で書き換えた値で、
 * どれでもない形にならない)。
 */
export function resolveColorSchemeChoice(
  stored: string | null
): ColorSchemeChoice {
  return isColorSchemeChoice(stored) ? stored : DEFAULT_COLOR_SCHEME;
}

/** 選択と端末の設定から、実際に見えている明暗を決める。 */
export function resolveColorScheme(
  choice: ColorSchemeChoice,
  systemPrefersLight: boolean
): ResolvedColorScheme {
  if (choice !== "system") return choice;
  return systemPrefersLight ? "light" : "dark";
}

/** `<html data-scheme>` に当てる値。`system` は属性を外す (`null`)。 */
export function schemeAttribute(
  choice: ColorSchemeChoice
): ResolvedColorScheme | null {
  return choice === "system" ? null : choice;
}
