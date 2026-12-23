/**
 * 立体のロゴの、横の面に貼る模様 (#1221 / ADR 1221)。種から毎回作る。
 *
 * 色はロゴの 3 色 (墨・紙・主色のティール) だけを使う。
 */

import { pickFrom, randomFrom } from "../../lib/home/logo-form";

export interface LogoColors {
  readonly ink: string;
  readonly paper: string;
  readonly accent: string;
}

type Motif = "dot" | "box" | "bar" | "wedge" | "slash" | "plus" | "arc";
const MOTIFS: readonly Motif[] = [
  "dot",
  "box",
  "bar",
  "wedge",
  "slash",
  "plus",
  "arc",
];
/** 一辺に並べるマスの数。 */
const COUNTS: readonly number[] = [10, 14, 20, 20, 30];

/** 正方形の canvas の全面に模様を描く。 */
export function drawLogoSkin(
  g: CanvasRenderingContext2D,
  seed: number,
  { ink, paper, accent }: LogoColors
): void {
  const random = randomFrom(seed ^ 0x9e3779b9);
  const span = (a: number, b: number): number => a + (b - a) * random();
  const edge = g.canvas.width;
  const count = pickFrom(COUNTS, random);
  const s = edge / count;
  const motif = pickFrom(MOTIFS, random);
  const [ground, first, second] = pickFrom(
    [
      [paper, ink, accent],
      [paper, ink, accent],
      [paper, accent, ink],
      [accent, paper, ink],
      [ink, paper, accent],
    ] as const,
    random
  );
  /** マスごとに -1〜1 でゆるく変わる値。まっすぐな波か、同心円。 */
  const wave = (): ((i: number, j: number) => number) => {
    const phase = span(0, 7);
    if (random() < 0.4) {
      const cx = span(0, count);
      const cy = span(0, count);
      return (i, j) => Math.sin(Math.hypot(i - cx, j - cy) * 0.5 + phase);
    }
    const kx = span(-0.7, 0.7);
    const ky = span(-0.7, 0.7);
    return (i, j) => Math.sin(i * kx + j * ky + phase);
  };
  const swell = wave();
  const tint = wave();
  const flip = wave();
  const share = span(-0.6, 0.9);
  const shuffled = random() < 0.35;

  g.fillStyle = ground;
  g.fillRect(0, 0, edge, edge);
  g.lineWidth = s * 0.3;
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < count; j++) {
      const x = i * s;
      const y = j * s;
      const k = 0.62 + 0.34 * swell(i, j);
      const inset = (s * (1 - k)) / 2;
      const turned = shuffled ? random() < 0.5 : flip(i, j) > 0;
      const color = tint(i, j) > share ? second : first;
      g.fillStyle = color;
      g.strokeStyle = color;
      g.beginPath();
      switch (motif) {
        case "dot":
          g.arc(x + s / 2, y + s / 2, (s / 2) * k, 0, Math.PI * 2);
          g.fill();
          break;
        case "box":
          g.fillRect(x + inset, y + inset, s * k, s * k);
          break;
        case "bar":
          // 隣のマスとつながるよう、半端な 1px を重ねる
          g.fillRect(x, y + inset, s + 0.5, s * k * 0.8);
          break;
        case "wedge":
          g.moveTo(x, y);
          g.lineTo(turned ? x + s : x, y + s);
          g.lineTo(x + s, turned ? y : y + s);
          g.fill();
          break;
        case "slash":
          g.moveTo(turned ? x : x + s, y);
          g.lineTo(turned ? x + s : x, y + s);
          g.stroke();
          break;
        case "plus":
          g.fillRect(x + s * 0.38, y + s * 0.12, s * 0.24, s * 0.76);
          g.fillRect(x + s * 0.12, y + s * 0.38, s * 0.76, s * 0.24);
          break;
        case "arc":
          drawArcs(g, x, y, s, turned);
          break;
      }
    }
  }
}

/** 向かい合う 2 つの角に四半円を引く。隣のマスとつながって、曲がりくねった線になる。 */
function drawArcs(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  s: number,
  turned: boolean
): void {
  const quarter = Math.PI / 2;
  const start = turned ? 0 : quarter;
  g.arc(turned ? x : x + s, y, s / 2, start, start + quarter);
  g.stroke();
  g.beginPath();
  g.arc(
    turned ? x + s : x,
    y + s,
    s / 2,
    start + quarter * 2,
    start + quarter * 3
  );
  g.stroke();
}
