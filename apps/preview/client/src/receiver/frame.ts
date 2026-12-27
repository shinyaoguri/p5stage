/** 受け側の 1 描画 (#1213)。取り込みは 1 回、面はその後にまとめて描く。 */

import {
  QUAD_CORNERS,
  edgeRamps,
  fitRect,
  rectQuad,
  type Matrix34,
  type OutputLayout,
  type Point,
  type Quad,
  type Rect,
  type ReceiverState,
  type Size,
  type VenueMesh,
} from "@p5stage/shared";

import type { CanvasSource } from "./canvas-source";
import type { Compositor, Picture } from "./compositor";
import { tintOf } from "./program";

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

/** 模擬投影の絵の、長いほうの画素の上限。機器の台数だけ持つので、4K のままにはしない。 */
const MAX_BEAM_EDGE = 1920;

function beamSize({ width, height }: Size): Size {
  const scale = Math.min(1, MAX_BEAM_EDGE / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

const rows = (m: Matrix34) =>
  [m.slice(0, 4), m.slice(4, 8), m.slice(8, 12)] as const;

/**
 * 合わせた並び (#1225) を、窓の画素と、映像を 0〜1 とした切り出し範囲に直す。
 *
 * - 作品 → 仮想キャンバス: 並びの合わせ方 (収める・埋める・引き伸ばす) で置く
 * - 出力 → 窓: 縦横比を保って中央に収める。窓がプロジェクタの解像度と同じ形なら、ぴったり重なる
 */
export function mappedPicture(
  { canvas, fit, output, view, beams, marks }: OutputLayout,
  content: Size,
  window: Size,
  mesh: VenueMesh | null = null
): Picture {
  const placed = fitRect(content, canvas, fit);
  const shown = fitRect(output.size, window, "contain");
  const scale = shown.width / output.size.width;
  const toWindow = ({ x, y }: Point): Point => ({
    x: shown.x + x * scale,
    y: shown.y + y * scale,
  });
  const toContent = (source: Rect): Rect => ({
    x: (source.x - placed.x) / placed.width,
    y: (source.y - placed.y) / placed.height,
    width: source.width / placed.width,
    height: source.height / placed.height,
  });
  const masks = output.masks.map((points) => points.map(toWindow));
  const shared = {
    masks,
    ...(output.maskMarks && {
      blurs: output.maskMarks.map(({ blur = 0 }) => blur * scale),
    }),
    ...(marks && { marks }),
    ...(output.color && { tint: tintOf(output.color) }),
  };
  if (view !== undefined) {
    // 模型が届く前に、合わせる前の絵を会場に出さない。
    if (mesh === null) return NOTHING;
    const [mx, my, mw] = rows(view.matrix);
    return {
      faces: [],
      ...shared,
      ...(beams && {
        // 出力窓と同じ関数で、機器の画素の絵を作る。
        beams: beams.map(({ layout, throw: thrown }) => {
          const size = beamSize(layout.output.size);
          return {
            size,
            picture: mappedPicture(layout, content, size, mesh),
            throw: thrown,
          };
        }),
      }),
      venue: {
        mesh,
        // 窓の余りへはみ出させない。
        clip: shown,
        matrix: [
          ...mx.map((n, i) => n * scale + mw[i]! * shown.x),
          ...my.map((n, i) => n * scale + mw[i]! * shown.y),
          ...mw,
        ],
        depth: view.depth,
        alone: view.alone,
        ...(view.shade && { shade: true }),
        ...(view.share && { share: view.share }),
        draws: view.draws.map(({ part, place, source, fade }) => {
          const [px, py, pw] = rows(place);
          return {
            part,
            place: [
              ...px.map((n, i) => (n - pw[i]! * placed.x) / placed.width),
              ...py.map((n, i) => (n - pw[i]! * placed.y) / placed.height),
              ...pw,
            ],
            source: toContent(source),
            ...(fade && { fade }),
          };
        }),
      },
    };
  }
  return {
    faces: output.faces.map(({ source, quad, fade }) => {
      const at = Object.fromEntries(
        QUAD_CORNERS.map((corner) => [corner, toWindow(quad[corner])])
      ) as unknown as Quad;
      return {
        source: toContent(source),
        quad: at,
        ...(fade && {
          fade: edgeRamps(at, {
            top: fade.top * scale,
            right: fade.right * scale,
            bottom: fade.bottom * scale,
            left: fade.left * scale,
          }).flatMap(([a, b, c]) => [a, b, 0, c]),
        }),
      };
    }),
    ...shared,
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
