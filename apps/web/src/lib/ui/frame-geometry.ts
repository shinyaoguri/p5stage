/**
 * 枠の線と十字の座標 (ADR 0064 追記「枠と十字の描き方」)。
 *
 * 十字付きの箱は、**枠の線と十字を 1 枚の SVG に同じ座標で描く**。枠 (`border`) と十字を
 * 別々の要素で描くと、中央寄せのレイアウトで位置が端数 (例: 55.05px) になったとき要素ごとに
 * 画素への丸め方が違い、1.5px の線と十字が僅かにずれる。1 枚の SVG なら丸めは 1 回で済む。
 *
 * - **枠のある箱** (メニュー・ダイアログ・区画): 線は CSS の `border` と同じく箱の内側に
 *   引き (中心は縁から `stroke / 2`)、十字の中心をその線の中心に置く
 * - **枠の無い箱** (作品の実行面): 十字を角そのものに置く
 *
 * 座標は箱の左上を原点にした px。十字は箱の外へ半分はみ出すので、描く SVG は
 * `overflow: visible` にする。DOM に触れない純ロジック。描くのは `scripts/ui/frame.ts`。
 */

import type { Corner, Side } from "./appear-schedule";

export interface FrameOptions {
  /** 線の太さ (`--stroke`)。 */
  readonly stroke: number;
  /** 十字の全長 (`--cross`)。 */
  readonly cross: number;
  /** 枠の線を引くか。 */
  readonly bordered: boolean;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** 線分。伸びる向きは `from` → `to`。 */
export interface Segment {
  readonly from: Point;
  readonly to: Point;
}

export interface FrameGeometry {
  /** 十字の中心。 */
  readonly crosses: Readonly<Record<Corner, Point>>;
  /** 枠の線 (枠の無い箱では空)。 */
  readonly lines: Readonly<Partial<Record<Side, Segment>>>;
  /** 地を敷く矩形 (線の中心で囲まれた範囲。枠が無ければ箱そのもの)。 */
  readonly ground: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  /** 十字 1 つの path (`d` 属性)。 */
  readonly crossPaths: Readonly<Record<Corner, string>>;
}

/**
 * 幅 `width`・高さ `height` の箱に描く線と十字。
 *
 * 線は**左上の角から**伸びる (上は左から右へ、左は上から下へ)。右と下は後から伸びて、
 * 右下の角で閉じる (右は上から下へ、下は左から右へ)。どの線も角の十字の中心から中心まで
 * 引くので、角で線どうしが重なって 1 本につながる。
 */
export function frameGeometry(
  width: number,
  height: number,
  options: FrameOptions
): FrameGeometry {
  const inset = options.bordered ? options.stroke / 2 : 0;
  const left = inset;
  const top = inset;
  const right = Math.max(inset, width - inset);
  const bottom = Math.max(inset, height - inset);

  const crosses: Record<Corner, Point> = {
    "top-left": { x: left, y: top },
    "top-right": { x: right, y: top },
    "bottom-right": { x: right, y: bottom },
    "bottom-left": { x: left, y: bottom },
  };

  // 線の端は十字の中心より `stroke / 2` 外まで延ばす。角で 2 本が重なって欠けが出ない
  // (端が平らな `butt` の線は、中心で止めると角の 1/4 が空く)。
  const reach = options.stroke / 2;
  const lines: Partial<Record<Side, Segment>> = options.bordered
    ? {
        top: {
          from: { x: left - reach, y: top },
          to: { x: right + reach, y: top },
        },
        left: {
          from: { x: left, y: top - reach },
          to: { x: left, y: bottom + reach },
        },
        right: {
          from: { x: right, y: top - reach },
          to: { x: right, y: bottom + reach },
        },
        bottom: {
          from: { x: left - reach, y: bottom },
          to: { x: right + reach, y: bottom },
        },
      }
    : {};

  const half = options.cross / 2;
  const crossPath = ({ x, y }: Point): string =>
    `M${round(x - half)} ${round(y)}H${round(x + half)}M${round(x)} ${round(y - half)}V${round(y + half)}`;

  return {
    crosses,
    lines,
    ground: { x: left, y: top, width: right - left, height: bottom - top },
    crossPaths: {
      "top-left": crossPath(crosses["top-left"]),
      "top-right": crossPath(crosses["top-right"]),
      "bottom-right": crossPath(crosses["bottom-right"]),
      "bottom-left": crossPath(crosses["bottom-left"]),
    },
  };
}

/** path の数値を短くする (1/1000 px まで。描画には十分)。 */
function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
