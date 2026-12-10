/**
 * エディタのコードの文字が、文字の影の色に対して読めること (ADR 0076 / ADR 0070)。
 *
 * コードは作品の上に重なり、文字には反対側の色の影を付けて輪郭を残す (地は敷かない)。
 * 影は文字のすぐ周りでいちばん濃く、そこでは影の色がそのまま地になる。既定テーマの
 * 文字色 (と行番号) が影の色に対して 4.5:1 (WCAG 2.x の AA) を保つことを見る。
 * 影の色は暗のとき墨 (`--bg`)、明のとき紙 (`--paper` と同じ値) で、構文色は明なら
 * `PAPER_PALETTE` になる。
 *
 * 作品そのものに対するコントラストは保証しない。真っ白 (明なら真っ黒) な作品の上では
 * 影の外側から作品の色が迫るので、札を敷いていた頃 (ADR 0069) より読みにくくなる。
 * 作品の見え方を優先した判断 (ADR 0076)。
 */

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  CODE_MUTED,
  INK_PALETTE,
  PAPER_CODE_MUTED,
  PAPER_PALETTE,
} from "../src/scripts/editor/themes";
import { SETTING_DEFS } from "../src/scripts/settings/definitions";

const tokensCss = readFileSync(
  new URL("../src/styles/tokens.css", import.meta.url),
  "utf8"
);

/** `--name: #rrggbb;` の値を読む。 */
function token(name: string): string {
  const match = new RegExp(`--${name}:\\s*(#[0-9a-f]{6})\\s*;`, "i").exec(
    tokensCss
  );
  if (match === null) throw new Error(`--${name} が tokens.css に無い`);
  return match[1]!;
}

const channels = (hex: string) =>
  [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));

/** WCAG 2.x の相対輝度。 */
function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((value) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

describe("コードの文字と影", () => {
  it("影のぼかしは 0 (影なし) から選べ、既定は影が付く", () => {
    expect(SETTING_DEFS.textShadowBlur.min).toBe(0);
    expect(SETTING_DEFS.textShadowBlur.default).toBeGreaterThan(0);
  });

  it.each(Object.entries(INK_PALETTE))(
    "既定テーマの %s (#%s) が、墨の影 (--bg) に対して 4.5:1 以上ある",
    (_role, hex) => {
      expect(contrast(`#${hex}`, token("bg"))).toBeGreaterThanOrEqual(4.5);
    }
  );

  it("行番号の色も墨の影に対して 4.5:1 以上ある", () => {
    expect(contrast(`#${CODE_MUTED}`, token("bg"))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(Object.entries(PAPER_PALETTE))(
    "紙の影の %s (#%s) が、紙 (--paper) に対して 4.5:1 以上ある",
    (_role, hex) => {
      expect(contrast(`#${hex}`, token("paper"))).toBeGreaterThanOrEqual(4.5);
    }
  );

  it("紙の影の行番号の色も紙に対して 4.5:1 以上ある", () => {
    expect(
      contrast(`#${PAPER_CODE_MUTED}`, token("paper"))
    ).toBeGreaterThanOrEqual(4.5);
  });
});
