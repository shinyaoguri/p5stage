/**
 * 404 ページの描画。点の集まりで「404」を描き、ポインタを近づけると散って戻る。
 *
 * p5.js は読まない (このページのためだけに数百 KB を落とさない)。素の Canvas 2D で
 * 「setup で点を置き、draw で毎フレーム動かす」形だけを真似る。
 *
 * 動きを減らす設定の閲覧者には、止まった画像を 1 枚だけ描く。
 */

import { THEME_CHANGE_EVENT } from "../../lib/theme";
import { prefersReducedMotion } from "./reduced-motion";

interface Dot {
  /** 帰る位置 (CSS ピクセル)。 */
  homeX: number;
  homeY: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** ゆらぎの位相。点ごとにずらして全体が一斉に揺れないようにする。 */
  phase: number;
}

/** 文字を点に置き換えるときの格子の間隔 (CSS ピクセル)。 */
const GRID = 7;
/** ポインタがこの距離より近い点を押しのける。 */
const REPEL_RADIUS = 70;

export function startNotFoundStage(canvas: HTMLCanvasElement): void {
  const context = canvas.getContext("2d");
  if (!context) return;

  const reducedMotion = prefersReducedMotion();

  let dots: Dot[] = [];
  let width = 0;
  let height = 0;
  let pointer: { x: number; y: number } | null = null;

  const setup = (): void => {
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const ratio = window.devicePixelRatio || 1;
    width = rect.width;
    height = rect.height;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);

    const previous = dots;
    dots = sampleText("404", width, height).map((home, index) => {
      // 大きさが変わったときは今の位置から新しい家へ歩かせる。
      const from = previous[index];
      return {
        homeX: home.x,
        homeY: home.y,
        x: from?.x ?? width / 2 + (Math.random() - 0.5) * width,
        y: from?.y ?? height / 2 + (Math.random() - 0.5) * height,
        vx: 0,
        vy: 0,
        phase: Math.random() * Math.PI * 2,
      };
    });
    if (reducedMotion) {
      for (const dot of dots) {
        dot.x = dot.homeX;
        dot.y = dot.homeY;
      }
      draw(0);
    }
  };

  const draw = (time: number): void => {
    const accent = getComputedStyle(canvas).getPropertyValue("--accent").trim();
    context.clearRect(0, 0, width, height);
    context.fillStyle = accent || "#3df5d6";
    const t = time / 1000;
    const radius = GRID * 0.36;

    for (const dot of dots) {
      if (!reducedMotion) step(dot, t, pointer);
      context.beginPath();
      context.arc(dot.x, dot.y, radius, 0, Math.PI * 2);
      context.fill();
    }
  };

  canvas.addEventListener("pointermove", (event) => {
    const rect = canvas.getBoundingClientRect();
    pointer = { x: event.clientX - rect.left, y: event.clientY - rect.top };
  });
  canvas.addEventListener("pointerleave", () => {
    pointer = null;
  });

  new ResizeObserver(setup).observe(canvas);
  setup();
  canvas.parentElement?.setAttribute("data-ready", "");

  if (reducedMotion) {
    window.addEventListener(THEME_CHANGE_EVENT, () => draw(0));
    return;
  }
  const loop = (time: number): void => {
    draw(time);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

/** 1 フレーム分、点を家へ引き戻し、ポインタからは押しのける。 */
function step(
  dot: Dot,
  t: number,
  pointer: { x: number; y: number } | null
): void {
  // 家の周りでゆっくり揺れる。
  const targetX = dot.homeX + Math.cos(t * 1.3 + dot.phase) * 1.5;
  const targetY = dot.homeY + Math.sin(t * 1.1 + dot.phase) * 1.5;
  dot.vx += (targetX - dot.x) * 0.02;
  dot.vy += (targetY - dot.y) * 0.02;

  if (pointer) {
    const dx = dot.x - pointer.x;
    const dy = dot.y - pointer.y;
    const distance = Math.hypot(dx, dy);
    if (distance > 0 && distance < REPEL_RADIUS) {
      const force = (1 - distance / REPEL_RADIUS) * 3;
      dot.vx += (dx / distance) * force;
      dot.vy += (dy / distance) * force;
    }
  }

  dot.vx *= 0.86;
  dot.vy *= 0.86;
  dot.x += dot.vx;
  dot.y += dot.vy;
}

/** 文字を画面外のキャンバスに描き、塗られた格子点を集める。 */
function sampleText(
  text: string,
  width: number,
  height: number
): { x: number; y: number }[] {
  const offscreen = document.createElement("canvas");
  offscreen.width = Math.ceil(width);
  offscreen.height = Math.ceil(height);
  const context = offscreen.getContext("2d");
  if (!context) return [];

  const fontSize = Math.min(width / 2.4, height * 0.62);
  context.font = `800 ${fontSize}px system-ui, -apple-system, sans-serif`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(text, width / 2, height / 2);

  const { data } = context.getImageData(
    0,
    0,
    offscreen.width,
    offscreen.height
  );
  const points: { x: number; y: number }[] = [];
  for (let y = GRID / 2; y < offscreen.height; y += GRID) {
    for (let x = GRID / 2; x < offscreen.width; x += GRID) {
      const alpha =
        data[(Math.floor(y) * offscreen.width + Math.floor(x)) * 4 + 3];
      if (alpha !== undefined && alpha > 128) points.push({ x, y });
    }
  }
  return points;
}
