/** 受け側の 1 描画 (#1213)。取り込みは 1 回、面はその後にまとめて描く。 */

import { fitRect, type ReceiverState, type Size } from "@p5stage/shared";

import type { CanvasSource } from "./canvas-source";
import type { Compositor, Face } from "./compositor";

/** 映像の全体を、縦横比を保って出力の中央に収める 1 面。余りは黒。 */
export function wholeOutput(content: Size, output: Size): readonly Face[] {
  const { x, y, width, height } = fitRect(content, output, "contain");
  return [
    {
      source: { x: 0, y: 0, width: 1, height: 1 },
      quad: {
        topLeft: { x, y },
        topRight: { x: x + width, y },
        bottomRight: { x: x + width, y: y + height },
        bottomLeft: { x, y: y + height },
      },
    },
  ];
}

/** 1 描画ぶん進め、状態を返す。映せるものが無ければ黒にする。 */
export function renderFrame(
  source: Pick<CanvasSource, "current">,
  compositor: Pick<Compositor, "capture" | "draw">,
  layout: (content: Size) => readonly Face[]
): ReceiverState {
  const current = source.current();
  if (current === null) {
    compositor.draw([]);
    return "waiting";
  }
  try {
    compositor.capture(current.canvas);
  } catch {
    // CORS の無い画像を描いた canvas など。作品としては正常に動いている。
    compositor.draw([]);
    return "blocked";
  }
  compositor.draw(layout(current.size));
  return "showing";
}
