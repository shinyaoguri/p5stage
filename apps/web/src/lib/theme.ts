/**
 * サイトのテーマ (#1298 / ADR 1298)。DOM に触らない部分だけを置く。選ぶ画面は
 * scripts/ui/theme-picker.ts、当てるのは scripts/ui/page-theme.ts、描画の前に当てるのは
 * lib/csp/pre-paint.ts。
 *
 * テーマが決めるのは地・文字・主色の 3 色だけで、残りのトークンは `themeTokens` が組む。
 * 「ティール」(既定) と「ライト」の 2 つは値を styles/tokens.css に持ち、組んだ値を当てない。
 *
 * 選択は端末ごとに `localStorage` に覚える。HTML は共有キャッシュに載るので、閲覧者ごとに
 * 変えない。
 */

import { HEX_COLOR, mix } from "./ui/color";
import { contrastRatio } from "./ui/design-tokens";

/** 地が明るいか暗いか。`<html data-scheme>` に当てる (暗いときは属性を外してもよい)。 */
export type ColorScheme = "light" | "dark";

export const THEME_COLOR_NAMES = ["bg", "fg", "accent"] as const;
export type ThemeColorName = (typeof THEME_COLOR_NAMES)[number];
export type ThemeColors = Readonly<Record<ThemeColorName, string>>;

/** 文字を載せる地。`scheme` はこの地の明暗。 */
export interface Ground {
  readonly scheme: ColorScheme;
  readonly bg: string;
  readonly fg: string;
}

/** 用意したテーマ。並びは選ぶ画面の順で、先頭が既定。 */
export const THEMES = [
  {
    id: "teal",
    label: "ティール",
    colors: { bg: "#0b0b0c", fg: "#f2f2ee", accent: "#3df5d6" },
  },
  {
    id: "lavender",
    label: "ラベンダー",
    colors: { bg: "#0f0d18", fg: "#f0eef8", accent: "#b9a4ff" },
  },
  {
    id: "lime",
    label: "ライム",
    colors: { bg: "#0c0f09", fg: "#f0f3e8", accent: "#c6f04a" },
  },
  {
    id: "pink",
    label: "ピンク",
    colors: { bg: "#140b11", fg: "#f8eef3", accent: "#ff8fc7" },
  },
  {
    id: "mono",
    label: "モノクロ",
    colors: { bg: "#000000", fg: "#f2f2f2", accent: "#f2f2f2" },
  },
  {
    id: "light",
    label: "ライト",
    colors: { bg: "#f6f6f1", fg: "#0b0b0c", accent: "#00756a" },
  },
  {
    id: "indigo",
    label: "インディゴ",
    colors: { bg: "#f3f3fa", fg: "#0d0c16", accent: "#4a3fc0" },
  },
  {
    id: "rose",
    label: "ローズ",
    colors: { bg: "#faf3f4", fg: "#160b0f", accent: "#a3195b" },
  },
] as const satisfies readonly {
  id: string;
  label: string;
  colors: ThemeColors;
}[];

/** 3 色を自分で決めるテーマ。 */
export const CUSTOM_THEME_ID = "custom";
export type ThemeId = (typeof THEMES)[number]["id"] | typeof CUSTOM_THEME_ID;

export const DEFAULT_THEME_ID = "teal" satisfies ThemeId;

/** 値を tokens.css に持つテーマと、その明暗。組んだトークンを当てない。 */
const STYLESHEET_THEMES: Partial<Record<ThemeId, ColorScheme>> = {
  teal: "dark",
  light: "light",
};

export interface ThemeChoice {
  readonly id: ThemeId;
  /** 自分で決めた 3 色。ほかのテーマに移っても残し、戻ったときに使う。 */
  readonly custom: ThemeColors | null;
}

export const DEFAULT_THEME: ThemeChoice = {
  id: DEFAULT_THEME_ID,
  custom: null,
};

/** `localStorage` のキー。値は `serializeTheme` の JSON。 */
export const THEME_STORAGE_KEY = "p5stage:theme";
/** テーマを選べるようにする前のキー (ADR 0070)。`light` だけを引き継ぐ。 */
export const LEGACY_SCHEME_STORAGE_KEY = "p5stage:color-scheme";

/**
 * テーマを変えたときに `window` へ流すイベントの名前。CSS 変数を読み直さないもの
 * (Monaco・canvas・favicon) が拾う。
 */
export const THEME_CHANGE_EVENT = "p5stage:theme-change";

/** テーマが宣言し直すトークンの名前。 */
export const THEME_TOKENS = [
  "bg",
  "fg",
  "muted",
  "surface",
  "rule",
  "accent",
  "on-accent",
  "live",
  "on-live",
  "danger",
  "ok",
  "info",
  "warn",
] as const;
export type ThemeTokens = Readonly<
  Record<(typeof THEME_TOKENS)[number], string>
>;

/** 意味を持つ色。テーマを変えても色相を保つ (値は tokens.css と同じ)。 */
const SIGNALS = {
  dark: {
    live: "#ffc24b",
    danger: "#ff6b5e",
    ok: "#7ad98a",
    info: "#8ec5ff",
    warn: "#ffcc66",
  },
  light: {
    live: "#8f5b00",
    danger: "#b93226",
    ok: "#21753a",
    info: "#1d5fa6",
    warn: "#9a4a00",
  },
} as const;

/** 文字に使う色のコントラスト比の下限 (WCAG 2.x の AA)。 */
const MIN_CONTRAST = 4.5;

const readable = (color: string, grounds: readonly string[]): boolean =>
  grounds.every(
    (ground) => (contrastRatio(color, ground) ?? 0) >= MIN_CONTRAST
  );

/** `pole` (白か黒) へ、`grounds` のどれの上でも読めるところまで寄せた色。 */
function towards(
  color: string,
  pole: string,
  grounds: readonly string[]
): string {
  for (let step = 0; step < 100; step++) {
    const moved = mix(color, pole, step / 100);
    if (readable(moved, grounds)) return moved;
  }
  return pole;
}

/** `color` を、地の上で読めるところまで寄せた色。読めていればそのまま返す。 */
export const readableOn = (
  color: string,
  { scheme, bg }: Pick<Ground, "scheme" | "bg">
): string => towards(color, scheme === "dark" ? "#ffffff" : "#000000", [bg]);

/** 塗りに載せる文字。黒か白のうち、よく読める方。 */
const onFill = (fill: string): string =>
  (contrastRatio("#000000", fill) ?? 0) >= (contrastRatio("#ffffff", fill) ?? 0)
    ? "#000000"
    : "#ffffff";

/** 文字を白と黒のどちらへ寄せるか。選んだ文字の色の側を優先し、読めなければ反対にする。 */
function textPole({ bg, fg }: ThemeColors): "#ffffff" | "#000000" {
  const lighter =
    (contrastRatio(fg, "#000000") ?? 0) >= (contrastRatio(bg, "#000000") ?? 0);
  const [chosen, other] = lighter
    ? (["#ffffff", "#000000"] as const)
    : (["#000000", "#ffffff"] as const);
  return readable(chosen, [bg]) ? chosen : other;
}

export const themeScheme = (colors: ThemeColors): ColorScheme =>
  textPole(colors) === "#ffffff" ? "dark" : "light";

/**
 * 3 色からトークンを組む。地は選んだ色のまま使い、文字に使う色はどれも、地と面の両方に
 * 対して読めるところまで動かす。どんな 3 色を渡しても読めない画面にはならない。
 */
export function themeTokens(colors: ThemeColors): ThemeTokens {
  const { bg } = colors;
  const pole = textPole(colors);
  const scheme = themeScheme(colors);
  // 面は地から文字の側へ少し寄せる。中間の明るさの地では、寄せると黒や白でも読めなく
  // なるので、反対の側へ寄せる。
  const near = mix(bg, pole, 0.05);
  const surface = readable(pole, [near])
    ? near
    : mix(bg, pole === "#ffffff" ? "#000000" : "#ffffff", 0.05);
  const text = (color: string) => towards(color, pole, [bg, surface]);
  const fg = text(colors.fg);
  const accent = text(colors.accent);
  const live = text(SIGNALS[scheme].live);
  return {
    bg,
    fg,
    muted: text(mix(bg, fg, 0.62)),
    surface,
    rule: mix(bg, fg, 0.15),
    accent,
    "on-accent": onFill(accent),
    live,
    "on-live": onFill(live),
    danger: text(SIGNALS[scheme].danger),
    ok: text(SIGNALS[scheme].ok),
    info: text(SIGNALS[scheme].info),
    warn: text(SIGNALS[scheme].warn),
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function parseColors(value: unknown): ThemeColors | null {
  if (!isRecord(value)) return null;
  const { bg, fg, accent } = value;
  const valid = (color: unknown): color is string =>
    typeof color === "string" && HEX_COLOR.test(color);
  return valid(bg) && valid(fg) && valid(accent)
    ? {
        bg: bg.toLowerCase(),
        fg: fg.toLowerCase(),
        accent: accent.toLowerCase(),
      }
    : null;
}

/** 選んだテーマの 3 色。 */
export function themeColors(choice: ThemeChoice): ThemeColors {
  if (choice.id === CUSTOM_THEME_ID && choice.custom !== null) {
    return choice.custom;
  }
  return (THEMES.find(({ id }) => id === choice.id) ?? THEMES[0]).colors;
}

/** 覚えた値からテーマを決める。形の違う値は採らない。 */
export function parseTheme(
  stored: string | null,
  legacyScheme: string | null = null
): ThemeChoice {
  if (stored === null) {
    return legacyScheme === "light"
      ? { id: "light", custom: null }
      : DEFAULT_THEME;
  }
  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    return DEFAULT_THEME;
  }
  if (!isRecord(value)) return DEFAULT_THEME;
  const custom = parseColors(value.custom);
  if (value.id === CUSTOM_THEME_ID && custom !== null) {
    return { id: CUSTOM_THEME_ID, custom };
  }
  const preset = THEMES.find(({ id }) => id === value.id);
  return { id: preset?.id ?? DEFAULT_THEME_ID, custom };
}

/** `<html>` に当てるもの。`tokens` が null なら tokens.css の値のまま使う。 */
export interface ThemePaint {
  readonly scheme: ColorScheme;
  readonly tokens: ThemeTokens | null;
}

export function themePaint(choice: ThemeChoice): ThemePaint {
  const scheme = STYLESHEET_THEMES[choice.id];
  if (scheme !== undefined) return { scheme, tokens: null };
  const colors = themeColors(choice);
  return { scheme: themeScheme(colors), tokens: themeTokens(colors) };
}

/**
 * 覚える値。描画の前のスクリプトは色を計算できない (小さく保つ) ので、当てるものも
 * 一緒に入れておく。
 */
export const serializeTheme = (choice: ThemeChoice): string =>
  JSON.stringify({ ...choice, ...themePaint(choice) });
