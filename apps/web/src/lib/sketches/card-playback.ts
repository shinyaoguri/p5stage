/**
 * カードのホバー再生で、実行 iframe をどの大きさで作り、どう縮めて置くか
 * (UI 刷新 U-3 / ADR 0040)。
 *
 * DOM に触らない純ロジック。カードのサムネイル (静止画) は canvas を
 * `object-fit: cover` で 4:3 の枠に切り揃えたものなので、**動かすときも同じ切り方**に
 * する。
 *
 * - 撮ったときの見え方 (`ThumbnailLayout`) があれば、iframe を**撮ったときの文書の
 *   大きさ**で作る。`windowWidth` を使うスケッチは撮ったときと同じ大きさで描き、
 *   固定の大きさのスケッチも同じ位置に canvas を置く。その canvas が枠を覆うように
 *   縮め、中央を揃える (cover と同じ)
 * - 無ければ (この仕組みより前に撮ったサムネイル・撮れなかった作品) カードの大きさの
 *   まま動かす。見え方は静止画と変わりうる — 受け入れる (#163 の決めたこと)
 */

import type { ThumbnailLayout } from "@p5stage/shared";

/** カードのサムネイルの枠 (CSS ピクセル)。 */
export interface PlaybackBox {
  readonly width: number;
  readonly height: number;
}

/**
 * 実行 iframe の置き方。器を `width` × `height` で作り、左上を原点に
 * `translate(x, y) scale(scale)` で置く。
 */
export interface PlaybackFrame {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly x: number;
  readonly y: number;
}

/** カードの大きさのまま置く。 */
function boxFrame(box: PlaybackBox): PlaybackFrame {
  return { width: box.width, height: box.height, scale: 1, x: 0, y: 0 };
}

export function playbackFrame(
  box: PlaybackBox,
  layout: ThumbnailLayout | null
): PlaybackFrame {
  if (layout === null || box.width <= 0 || box.height <= 0) {
    return boxFrame(box);
  }
  const { viewport, canvas } = layout;

  // canvas が文書からはみ出していた (文書より大きい固定の canvas) なら、はみ出した
  // 分まで文書を広げる。静止画は canvas 全体を写しているので、動かすときも全体を
  // 見せる。画面幅に合わせて描くスケッチは canvas が文書に収まっているので、
  // 大きさは撮ったときのまま変わらない。
  const width = Math.max(viewport.width, canvas.x + canvas.width);
  const height = Math.max(viewport.height, canvas.y + canvas.height);

  // cover: canvas の短い方の辺が枠いっぱいになる倍率。
  const scale = Math.max(box.width / canvas.width, box.height / canvas.height);
  return {
    width,
    height,
    scale,
    // canvas の中心を枠の中心に合わせる。
    x: box.width / 2 - (canvas.x + canvas.width / 2) * scale,
    y: box.height / 2 - (canvas.y + canvas.height / 2) * scale,
  };
}
