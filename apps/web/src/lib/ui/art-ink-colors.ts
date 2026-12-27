/**
 * 作品に重ねた文字の、明るい側と暗い側の色 (#1276 / ADR 1276)。DOM に触らない。
 */

import { readableOn, type ColorScheme, type Ground } from "../theme";
import type { Ink } from "./art-ink";

/**
 * どちらの色でも、この灰色の上で 4.5:1 を保つ。作品の明るさは墨と紙の間のどこにでもなるので、
 * 墨と紙の上で読めるだけでは足りない。
 */
const MARGIN: Readonly<Record<ColorScheme, string>> = {
  dark: "#404040",
  light: "#b8b8b8",
};

/** 反対側の色で書くときの地と文字。styles/tokens.css の墨と紙。 */
const PLAIN: Readonly<Record<ColorScheme, Ground>> = {
  dark: { scheme: "dark", bg: "#0b0b0c", fg: "#f2f2ee" },
  light: { scheme: "light", bg: "#f6f6f1", fg: "#0b0b0c" },
};

const schemeOf = (ink: Ink): ColorScheme =>
  ink === "light" ? "dark" : "light";

/** その側の文字の反対側の色。縁とぼかしに使う。 */
export const groundFor = (ink: Ink, base: Ground): Ground =>
  base.scheme === schemeOf(ink) ? base : PLAIN[schemeOf(ink)];

/** `color` (元の配色での色) を、その側で読める色にする。色相はできるだけ残す。 */
export function inkColor(color: string, ink: Ink, base: Ground): string {
  const ground = groundFor(ink, base);
  // 本文の色は寄せずに置き換える。白を読めるところまで暗くすると、中途半端な灰色になる。
  const from =
    color.toLowerCase() === base.fg.toLowerCase() ? ground.fg : color;
  return readableOn(from, { scheme: ground.scheme, bg: MARGIN[ground.scheme] });
}

/** `getComputedStyle` の色を `#rrggbb` と不透明度に分ける。読めない書き方なら null。 */
export function parseComputedColor(
  value: string
): { readonly hex: string; readonly alpha: number } | null {
  const unit = value.startsWith("color(srgb ") ? 255 : 1;
  if (unit === 1 && !value.startsWith("rgb")) return null;
  const numbers = value
    .slice(value.indexOf("(") + 1)
    .replace(/^srgb /, "")
    .match(/-?[\d.]+(?:e-?\d+)?/g)
    ?.map(Number);
  if (numbers === undefined || numbers.length < 3) return null;
  const hex = numbers
    .slice(0, 3)
    .map((channel) =>
      Math.min(255, Math.max(0, Math.round(channel * unit)))
        .toString(16)
        .padStart(2, "0")
    )
    .join("");
  return { hex: `#${hex}`, alpha: numbers[3] ?? 1 };
}

/** まわり 8 方向の 1px。ぼかさない。 */
export const edgeShadow = (color: string): string =>
  [-1, 0, 1]
    .flatMap((x) => [-1, 0, 1].map((y) => [x, y] as const))
    .filter(([x, y]) => x !== 0 || y !== 0)
    .map(([x, y]) => `${x}px ${y}px 0 ${color}`)
    .join(", ");
