interface Point {
  readonly x: number;
  readonly y: number;
}

const clamp = (v: number) => Math.max(0, Math.min(1, v));

/**
 * 直前の点から現在地までの線分が正方形に入った位置。
 * SVG の rect と同じく左上が 0、右上 1、右下 2、左下 3、左上で 4 に戻る。
 * 進入前の座標がないとき (最初のイベントやスクロール) は最寄りの辺へ下ろす。
 */
export function entryOffset(
  box: Pick<DOMRectReadOnly, "left" | "top" | "width" | "height">,
  current: Point,
  previous?: Point
): number {
  const x = clamp((current.x - box.left) / box.width);
  const y = clamp((current.y - box.top) / box.height);
  // 各辺から内側への符号付き距離。斜めに角を横切る場合は、最後に
  // 距離が非負になった辺で初めて四辺すべての内側に入る。
  const distances = [y, 1 - x, 1 - y, x];
  let side = distances.indexOf(Math.min(...distances));
  let u = side % 2 === 0 ? x : y;
  if (previous) {
    const px = (previous.x - box.left) / box.width;
    const py = (previous.y - box.top) / box.height;
    let entered = -1;
    for (const [i, before] of [py, 1 - px, 1 - py, px].entries()) {
      const after = distances[i]!;
      if (before > 0 || after === before) continue;
      const t = -before / (after - before);
      if (t <= entered) continue;
      entered = t;
      side = i;
      u = i % 2 === 0 ? px + (x - px) * t : py + (y - py) * t;
    }
  }
  return (side + (side >= 2 ? 1 - clamp(u) : clamp(u))) % 4;
}
