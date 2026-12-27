/**
 * どの画面がどの出力かを見分ける印 (#1373)。出力の番号・上向きの矢印・四隅の印を描く。
 * 会場に映るので、言葉は載せない。
 */
import type { Size } from "@p5stage/shared";

export function drawMark(
  canvas: HTMLCanvasElement,
  { width, height }: Size,
  n: number
): void {
  // 大きさを入れ直すと、前の絵が消える。
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext("2d");
  if (g === null) return;
  const unit = Math.min(width, height) / 12;
  // 投影では、黒だけが光を出さない。
  g.fillStyle = "black";
  g.fillRect(0, 0, width, height);
  g.fillStyle = "white";

  // 四隅。端が切れていれば欠けて見える。
  const long = unit * 2;
  const thick = Math.max(2, unit / 6);
  for (const x of [0, 1])
    for (const y of [0, 1]) {
      g.fillRect(x * (width - long), y * (height - thick), long, thick);
      g.fillRect(x * (width - thick), y * (height - long), thick, long);
    }

  const middle = width / 2;
  const top = height / 2 - unit * 4;
  g.beginPath();
  g.moveTo(middle, top);
  g.lineTo(middle - unit, top + unit * 1.5);
  g.lineTo(middle + unit, top + unit * 1.5);
  g.fill();
  g.font = `700 ${unit * 5}px system-ui, sans-serif`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(String(n), middle, height / 2 + unit);
}
