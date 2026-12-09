/**
 * エディタのコードの札で、既定テーマの文字が読めること (ADR 0068 / ADR 0070)。
 *
 * サイトが明のときは札が紙になり、構文色は `PAPER_PALETTE` になる。そちらでいちばん
 * 厳しいのは**真っ黒な作品の上**。
 *
 * コードは作品の上に重なり、文字の下には行ごとに墨の札を敷く。札は少し透かすので、
 * 地の実効の色は下の作品で変わる。いちばん厳しいのは**真っ白な作品の上**で、そこでも
 * 既定テーマの文字色 (と行番号) が札に対して 4.5:1 (WCAG 2.x の AA) を保つことを見る。
 * 札の濃さは設定で変えられるので、**設定の下限**で確かめる。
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

/**
 * 札を作品の上に重ねたときの実効の色。CSS の
 * `color-mix(in srgb, var(--bg) N%, transparent)` を下の色の上に重ねた結果と同じ
 * (sRGB の値のまま混ぜる)。
 */
function cardOver(behind: string, opacity: number, cardToken = "bg"): string {
  const card = channels(token(cardToken));
  const under = channels(behind);
  return `#${card
    .map((value, i) =>
      Math.round(value * opacity + under[i]! * (1 - opacity))
        .toString(16)
        .padStart(2, "0")
    )
    .join("")}`;
}

const WHITE = "#ffffff";
const BLACK = "#000000";
const minimum = SETTING_DEFS.cardOpacity.min;

describe("コードの札", () => {
  it("札を重ねた色の計算が合う (濃さ 1 なら墨、0 なら下の色)", () => {
    expect(cardOver(WHITE, 1)).toBe(token("bg"));
    expect(cardOver(WHITE, 0)).toBe(WHITE);
  });

  it("下限の濃さは既定値を超えない", () => {
    expect(minimum).toBeLessThanOrEqual(SETTING_DEFS.cardOpacity.default);
  });

  it.each(Object.entries(INK_PALETTE))(
    "既定テーマの %s (#%s) が、下限の濃さの札を真っ白な作品に重ねても 4.5:1 以上ある",
    (_role, hex) => {
      expect(
        contrast(`#${hex}`, cardOver(WHITE, minimum))
      ).toBeGreaterThanOrEqual(4.5);
    }
  );

  it("行番号の色も同じ条件で 4.5:1 以上ある", () => {
    expect(
      contrast(`#${CODE_MUTED}`, cardOver(WHITE, minimum))
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("サイトの --muted のままでは下限の札に届かない (行番号とコメントを分けた理由)", () => {
    // `--muted` を戻すと読めなくなることを、ここで固定しておく。
    expect(contrast(token("muted"), cardOver(WHITE, minimum))).toBeLessThan(
      4.5
    );
  });

  it("明の札の地は紙 (明暗で変わらない --paper と同じ値)", () => {
    expect(cardOver(BLACK, 1, "paper")).toBe(token("paper"));
  });

  it.each(Object.entries(PAPER_PALETTE))(
    "紙の札の %s (#%s) が、下限の濃さの札を真っ黒な作品に重ねても 4.5:1 以上ある",
    (_role, hex) => {
      expect(
        contrast(`#${hex}`, cardOver(BLACK, minimum, "paper"))
      ).toBeGreaterThanOrEqual(4.5);
    }
  );

  it("紙の札の行番号の色も同じ条件で 4.5:1 以上ある", () => {
    expect(
      contrast(`#${PAPER_CODE_MUTED}`, cardOver(BLACK, minimum, "paper"))
    ).toBeGreaterThanOrEqual(4.5);
  });
});
