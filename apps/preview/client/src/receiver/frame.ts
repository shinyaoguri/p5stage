/** 受け側の 1 描画 (#1213)。取り込みは 1 回、面はその後にまとめて描く。 */

import {
  QUAD_CORNERS,
  fitRect,
  rectQuad,
  type OutputLayout,
  type Point,
  type Quad,
  type ReceiverState,
  type Size,
} from "@p5stage/shared";

import type { CanvasSource } from "./canvas-source";
import type { Compositor, Picture } from "./compositor";

/** 何も映さない。 */
export const NOTHING: Picture = { faces: [], masks: [] };

/** 映像の全体を、縦横比を保って窓の中央に収める 1 面。余りは黒。 */
export function wholePicture(content: Size, window: Size): Picture {
  return {
    faces: [
      {
        source: { x: 0, y: 0, width: 1, height: 1 },
        quad: rectQuad(fitRect(content, window, "contain")),
      },
    ],
    masks: [],
  };
}

/**
 * 合わせた並び (#1225) を、窓の画素と、映像を 0〜1 とした切り出し範囲に直す。
 *
 * - 作品 → 仮想キャンバス: 並びの合わせ方 (収める・埋める・引き伸ばす) で置く
 * - 出力 → 窓: 縦横比を保って中央に収める。窓がプロジェクタの解像度と同じ形なら、ぴったり重なる
 */
export function mappedPicture(
  { canvas, fit, output }: OutputLayout,
  content: Size,
  window: Size
): Picture {
  const placed = fitRect(content, canvas, fit);
  const shown = fitRect(output.size, window, "contain");
  const scale = shown.width / output.size.width;
  const toWindow = ({ x, y }: Point): Point => ({
    x: shown.x + x * scale,
    y: shown.y + y * scale,
  });
  return {
    faces: output.faces.map(({ source, quad }) => ({
      source: {
        x: (source.x - placed.x) / placed.width,
        y: (source.y - placed.y) / placed.height,
        width: source.width / placed.width,
        height: source.height / placed.height,
      },
      quad: Object.fromEntries(
        QUAD_CORNERS.map((corner) => [corner, toWindow(quad[corner])])
      ) as unknown as Quad,
    })),
    masks: output.masks.map((points) => points.map(toWindow)),
  };
}

/** 1 描画ぶん進め、状態を返す。映せるものが無ければ黒にする。 */
export function renderFrame(
  source: Pick<CanvasSource, "current">,
  compositor: Pick<Compositor, "capture" | "draw">,
  arrange: (content: Size) => Picture
): ReceiverState {
  const current = source.current();
  if (current === null) {
    compositor.draw(NOTHING);
    return "waiting";
  }
  try {
    compositor.capture(current.canvas);
  } catch {
    // CORS の無い画像を描いた canvas など。作品としては正常に動いている。
    compositor.draw(NOTHING);
    return "blocked";
  }
  compositor.draw(arrange(current.size));
  return "showing";
}
