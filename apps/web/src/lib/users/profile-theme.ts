/**
 * 作者がプロフィールの本文で上書きできる見た目の値 (#492 / ADR 0073 決定 3)。
 *
 * DOM にも D1 にも触らない。値は決まった形 (`#rrggbb`・一覧の書体・範囲内の整数) だけを通す。
 * **`parseProfileTheme` を通っていない値を style に入れない** — `url()` や自由な文字列を
 * 持ち込ませないため。
 *
 * 作者が選ぶ色は 3 つだけで、残り (補う文字・面・罫・主色に載せる文字) は読める濃さを
 * ここで決める。作者に全部を選ばせると、どこかの組が読めなくなる。
 */

import type { ResolvedColorScheme } from "../color-scheme";
import { contrastRatio } from "../ui/design-tokens";

/** 明暗の両方の値を持つ (ADR 0070)。 */
export const PROFILE_SCHEMES = ["light", "dark"] as const;

export const PROFILE_COLORS = ["accent", "bg", "fg"] as const;
export type ProfileColor = (typeof PROFILE_COLORS)[number];

/** 選べる書体。自分のオリジンから配っているものだけ (ADR 0048)。 */
export const PROFILE_FONTS = {
  body: { label: "M PLUS U", family: "var(--body-font-family)" },
  code: { label: "M PLUS 1 Code", family: "var(--code-font-family)" },
} as const;
export type ProfileFont = keyof typeof PROFILE_FONTS;

/** 角の丸みの上限 (px)。下限は 0。 */
export const PROFILE_RADIUS_MAX = 16;

/** 保存できるコントラスト比の下限 (WCAG 2.x の AA)。 */
export const PROFILE_MIN_CONTRAST = 4.5;

export type ProfilePalette = Readonly<Record<ProfileColor, string>>;

export interface ProfileTheme {
  readonly light: ProfilePalette;
  readonly dark: ProfilePalette;
  readonly font: ProfileFont;
  readonly radius: number;
}

const HEX = /^#[0-9a-f]{6}$/i;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function parsePalette(value: unknown): ProfilePalette | null {
  if (!isRecord(value)) return null;
  const { accent, bg, fg } = value;
  const colors = [accent, bg, fg];
  if (!colors.every((c): c is string => typeof c === "string" && HEX.test(c))) {
    return null;
  }
  const [a, b, f] = colors.map((c) => c.toLowerCase());
  return { accent: a!, bg: b!, fg: f! };
}

/** 外から来た値を確かめる。1 つでも形が違えば null (コントラストは `contrastIssues`)。 */
export function parseProfileTheme(value: unknown): ProfileTheme | null {
  if (!isRecord(value)) return null;
  const light = parsePalette(value.light);
  const dark = parsePalette(value.dark);
  const { font, radius } = value;
  if (light === null || dark === null) return null;
  if (typeof font !== "string" || !Object.hasOwn(PROFILE_FONTS, font)) {
    return null;
  }
  if (
    typeof radius !== "number" ||
    !Number.isInteger(radius) ||
    radius < 0 ||
    radius > PROFILE_RADIUS_MAX
  ) {
    return null;
  }
  return { light, dark, font: font as ProfileFont, radius };
}

/** `from` から `to` へ `share` (0〜1) だけ寄せた色。 */
function mix(from: string, to: string, share: number): string {
  const channel = (offset: number) => {
    const a = Number.parseInt(from.slice(offset, offset + 2), 16);
    const b = Number.parseInt(to.slice(offset, offset + 2), 16);
    return Math.round(a + (b - a) * share)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(1)}${channel(3)}${channel(5)}`;
}

const readable = (color: string, ground: string): boolean =>
  (contrastRatio(color, ground) ?? 0) >= PROFILE_MIN_CONTRAST;

export interface ReadableFix {
  readonly color: string;
  readonly direction: "darker" | "lighter";
}

/**
 * 地に対して読めるところまで、いちばん少なく動かした色。黒か白のどちらかは必ず
 * 4.5:1 を超える (低い方でも 4.58:1) ので、答えはいつもある。
 */
export function readableFix(color: string, ground: string): ReadableFix {
  for (let step = 0; step < 100; step++) {
    const darker = mix(color, "#000000", step / 100);
    if (readable(darker, ground)) return { color: darker, direction: "darker" };
    const lighter = mix(color, "#ffffff", step / 100);
    if (readable(lighter, ground)) {
      return { color: lighter, direction: "lighter" };
    }
  }
  return readable("#000000", ground)
    ? { color: "#000000", direction: "darker" }
    : { color: "#ffffff", direction: "lighter" };
}

export interface ContrastIssue {
  readonly scheme: ResolvedColorScheme;
  /** 地に対して読めない色。主色もリンクの文字になるので測る。 */
  readonly color: "fg" | "accent";
  readonly ratio: number;
  readonly fix: ReadableFix;
}

/** 読めない組を挙げる。空でなければ保存できない。 */
export function contrastIssues(
  theme: Pick<ProfileTheme, ResolvedColorScheme>
): ContrastIssue[] {
  return PROFILE_SCHEMES.flatMap((scheme) =>
    (["fg", "accent"] as const).flatMap((color) => {
      const { bg, [color]: value } = theme[scheme];
      const ratio = contrastRatio(value, bg) ?? 0;
      return ratio >= PROFILE_MIN_CONTRAST
        ? []
        : [{ scheme, color, ratio, fix: readableFix(value, bg) }];
    })
  );
}

/** 比の表示。4.49 を「4.5」と丸めると、足りないのに足りて見えるので切り捨てる。 */
export function formatRatio(ratio: number): string {
  return `${(Math.floor(ratio * 10) / 10).toFixed(1)}:1`;
}

/** 本文の領域で宣言し直すトークンの名前。 */
export const PROFILE_COLOR_TOKENS = [
  "bg",
  "fg",
  "muted",
  "surface",
  "rule",
  "accent",
  "on-accent",
] as const;

/**
 * 3 色から、本文の領域で宣言し直す色のトークンを組む。補う文字と面は、地と面の
 * どちらの上でも 4.5:1 を保つ範囲で薄める (保てなければ薄めない)。
 */
export function paletteTokens({
  accent,
  bg,
  fg,
}: ProfilePalette): Record<(typeof PROFILE_COLOR_TOKENS)[number], string> {
  const surface =
    [0.07, 0.05, 0.03]
      .map((share) => mix(bg, fg, share))
      .find((face) => readable(fg, face) && readable(accent, face)) ?? bg;
  const muted =
    [0.4, 0.3, 0.2, 0.1]
      .map((share) => mix(fg, bg, share))
      .find((text) => readable(text, bg) && readable(text, surface)) ?? fg;
  return {
    bg,
    fg,
    muted,
    surface,
    rule: mix(bg, fg, 0.18),
    accent,
    "on-accent": readable("#ffffff", accent) ? "#ffffff" : "#000000",
  };
}
