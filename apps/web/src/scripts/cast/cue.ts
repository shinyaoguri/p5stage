/**
 * 幕間の演出 (#873)。作者のエディタのタブが隠れたことを、投影を見ている作者に知らせる合図。
 *
 * 会場に映るので、言葉も警告の印も出さない。観客には作品の一部に見えるようにし、作者には、どの演出にも
 * 入っている「窓とコードの印」で分かるようにする。作品のコードや画素には頼らないので、作品が静止して
 * いても動く。
 */
export const CUES = ["echo", "orbit", "iris", "stars", "contours"] as const;
export type Cue = (typeof CUES)[number];

export function readCue(value: string | null): Cue | null {
  return CUES.find((cue) => cue === value) ?? null;
}

/** 縦横のうち短いほうをこの長さとして描く。大きさの違う出力でも、同じ構図になる。 */
const SHORT_SIDE = 640;
/** 描く画素の上限。細かい出力が並んでも、作品の描画を圧迫しない。 */
const MAX_SIDE = 2048;
const FRAME_MS = 1000 / 30;
const LEAVE_MS = 400;

type Context = CanvasRenderingContext2D;
type Draw = (g: Context, w: number, h: number, t: number) => void;

// 投影では黒だけが光を出さない。ほかは暗い画面の主色・知らせ・注意の色と、紙の色。
const BLACK = "#000";
const MINT = "#3df5d6";
const ICE = "#8ec5ff";
const GOLD = "#ffcc66";
const PAPER = "#f6f6f1";

const { sin, cos, exp, PI } = Math;

/** 窓とコードの印。`x`・`y` は中心。 */
function sign(g: Context, x: number, y: number, size: number, plate = true) {
  g.save();
  g.translate(x, y);
  g.scale(size / 60, size / 60);
  g.translate(-30, -24);
  if (plate) {
    g.fillStyle = BLACK;
    g.fillRect(0, 0, 60, 48);
  }
  g.strokeStyle = GOLD;
  g.lineWidth = 2.5;
  g.stroke(
    new Path2D(
      "M6 6H54V42H6Z M19 18L13 24 19 30 M41 18L47 24 41 30 M34 13L26 35"
    )
  );
  g.restore();
}

/** 印を置く右下の位置。 */
const corner = (w: number, h: number): [number, number] => [
  w * 0.95 - 32,
  h * 0.92 - 26,
];

/** 作品を残し、右下で 2 つの窓がゆっくり重なる。 */
const echo: Draw = (g, w, h, t) => {
  const [x, y] = corner(w, h);
  const apart = 0.5 + 0.5 * cos(t * 0.9);
  sign(g, x, y, 64);
  g.globalAlpha = 0.55;
  sign(g, x - 10 * apart, y - 9 * apart, 64, false);
  g.globalAlpha = 1;
};

/** 作品を残し、細い光が縁を巡って右下の印に戻る。 */
const orbit: Draw = (g, w, h, t) => {
  const x = w * 0.05;
  const y = h * 0.08;
  const width = w - 2 * x;
  const height = h - 2 * y;
  const around = 2 * (width + height);
  g.strokeStyle = GOLD;
  g.lineWidth = 1;
  g.globalAlpha = 0.25;
  g.strokeRect(x, y, width, height);
  // 縁は左上から右回りにたどる。半周した所が右下。
  const lap = (t / 4.8) % 1;
  const eased = lap < 0.5 ? 4 * lap ** 3 : 1 - (2 - 2 * lap) ** 3 / 2;
  const head = around * (0.5 + eased);
  g.lineWidth = 2;
  for (const step of [1, 2, 3]) {
    const tail = (around * step * step) / 100;
    g.globalAlpha = 1 / step;
    g.setLineDash([tail, around - tail]);
    g.lineDashOffset = tail - head;
    g.strokeRect(x, y, width, height);
  }
  g.setLineDash([]);
  g.globalAlpha = 1;
  sign(g, x + width, y + height, 56);
};

/** 作品が暗くなり、中央の印を幾何学模様が囲む。 */
const iris: Draw = (g, w, h, t) => {
  g.globalAlpha = 0.95;
  g.fillStyle = BLACK;
  g.fillRect(0, 0, w, h);
  g.save();
  g.translate(w / 2, h / 2);
  g.scale(1.47, 1.47);
  g.rotate((t * PI) / 15);
  g.strokeStyle = GOLD;
  g.lineWidth = 1;
  g.globalAlpha = 1;
  g.setLineDash([1, 5]);
  g.beginPath();
  g.arc(0, 0, 184, 0, 2 * PI);
  g.stroke();
  g.setLineDash([]);
  g.fillStyle = GOLD;
  for (const side of [-1, 1]) {
    g.beginPath();
    g.arc(184 * side, 0, 3, 0, 2 * PI);
    g.fill();
  }
  const breath = 0.5 - 0.5 * cos(t * 0.7);
  g.scale(1 - 0.2 * breath, 1 - 0.2 * breath);
  g.rotate(-0.38 * breath);
  g.lineWidth = 0.8;
  g.globalAlpha = 0.62;
  for (let i = 0; i < 36; i++) {
    g.rotate(PI / 18);
    g.beginPath();
    g.ellipse(53, 0, 122, 70, 0, 0, 2 * PI);
    g.stroke();
  }
  g.restore();
  sign(g, w / 2, h / 2, 96, false);
};

// 星の位置は毎回同じ。毎フレーム乱数を引くと瞬いてしまう。
const dust = Array.from({ length: 1800 }, (_, i) => ({
  u: (i * 0.61803399) % 1,
  v: sin(i * 421.7) * cos(i * 17.3),
  phase: i * 3.87,
  size: 0.65 + (i % 11) / 9,
}));

/** 星の川から粒が集まり、星座を結んではほどける。 */
const stars: Draw = (g, w, h, t) => {
  g.fillStyle = BLACK;
  g.fillRect(0, 0, w, h);
  const sky = g.createLinearGradient(0, 0, w, h);
  sky.addColorStop(0, ICE);
  sky.addColorStop(0.5, PAPER);
  sky.addColorStop(1, MINT);
  const river = (u: number) =>
    h *
    (0.72 -
      0.45 * u +
      0.12 * sin(6 * u + t * 0.18) +
      0.055 * cos(11 * u - t * 0.24));
  // 星雲のほのかな色と星屑を同じ流れに沿わせる。
  for (let i = 0; i < 10; i++) {
    const u = (i + 0.5) / 10;
    const x = u * w;
    const y = river(u);
    const radius = Math.min(w, h) * (0.26 + 0.07 * sin(t * 0.22 + i));
    const mist = g.createRadialGradient(x, y, 0, x, y, radius);
    mist.addColorStop(0, i % 3 === 0 ? MINT : ICE);
    mist.addColorStop(1, "transparent");
    g.globalAlpha = 0.11;
    g.fillStyle = mist;
    g.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }
  g.fillStyle = sky;
  for (const { u, v, phase, size } of dust) {
    const x = u * w + 8 * sin(t * 0.11 + phase);
    const y =
      phase % 5 < 1
        ? h * (v + 0.5)
        : river(u) + v * h * (0.44 + 0.12 * sin(phase + t * 0.25));
    g.globalAlpha = 0.58 + 0.28 * cos(t * 0.48 + phase);
    g.fillRect(x, y, size, size);
  }
  for (let group = 0; group < 5; group++) {
    const u = (group + 0.5) / 5;
    const cx = u * w + 22 * cos(group * 7 + t * 0.17);
    const cy = river(u) + 48 * sin(group * 4 + t * 0.22);
    const pulse = 0.5 + 0.5 * cos(t * 0.55 + group * 2.6);
    const spread = Math.min(w * 0.105, h * 0.155);
    g.strokeStyle = sky;
    g.lineWidth = 1.5;
    g.beginPath();
    for (let k = 0; k < 8; k++) {
      const angle = k * (1.55 + group * 0.28) + group * 5 + t * 0.065;
      const radius =
        spread * Math.sqrt(k / 7) * (1 + 0.19 * sin(k * 3 + t * 0.32));
      const x = cx + radius * cos(angle);
      const y = cy + radius * sin(angle);
      g.lineTo(x, y);
      g.fillStyle = k === 0 ? GOLD : PAPER;
      g.globalAlpha = 0.86;
      const r = k === 0 ? 3.8 : 1.9;
      g.fillRect(x - r, y - r, 2 * r, 2 * r);
      if (k === 0) {
        g.fillRect(x - 12, y - 0.5, 24, 1);
        g.fillRect(x - 0.5, y - 12, 1, 24);
      }
      for (let j = 0; j < 20; j++) {
        const a = angle + j * 2.4 + t * (0.25 + 0.009 * j);
        const d = (j + 2) * (0.44 + 3.8 * (1 - pulse));
        g.globalAlpha = (1 - j / 24) * 0.72;
        g.fillRect(x + d * cos(a), y + d * sin(a), 2, 2);
      }
    }
    g.globalAlpha = 0.16 + 0.78 * pulse * pulse;
    g.stroke();
  }
  g.globalAlpha = 1;
  sign(g, ...corner(w, h), 64);
};

/** 重なる線が尾根を描き、波のように地形が移り変わる。 */
const contours: Draw = (g, w, h, t) => {
  g.fillStyle = BLACK;
  g.fillRect(0, 0, w, h);
  const color = g.createLinearGradient(0, 0, w, h);
  color.addColorStop(0, MINT);
  color.addColorStop(0.42, ICE);
  color.addColorStop(0.68, PAPER);
  color.addColorStop(1, GOLD);
  g.lineJoin = "round";
  g.strokeStyle = color;
  // 奥から順に尾根の下を塗る。手前の山が後ろの線を隠し、奥行きが出る。
  const rows = 76;
  for (let row = 0; row <= rows; row++) {
    const z = row / rows;
    const phase = z * 5 + t * 0.24;
    const left = 0.3 + 0.12 * sin(phase);
    const right = 0.71 + 0.08 * cos(phase * 0.81);
    const swell = 0.25 + 0.13 * cos(phase * 1.4);
    g.beginPath();
    for (let i = 0; i <= 220; i++) {
      const u = i / 220;
      const x = u + 0.018 * sin(u * 17 + phase);
      const peaks =
        swell * exp(-62 * (x - left) ** 2) +
        (0.52 - swell) * exp(-45 * (x - right) ** 2);
      const ripple =
        0.043 * sin(x * 13 + phase * 1.8) + 0.018 * sin(x * 31 - phase * 2);
      g.lineTo(u * w, (0.41 + z * 0.79 - peaks + ripple) * h);
    }
    g.lineTo(w, h * 2);
    g.lineTo(0, h * 2);
    g.globalAlpha = 1;
    g.fill();
    g.lineWidth = row % 6 === 0 ? 2 : 1;
    g.globalAlpha = row % 6 === 0 ? 0.95 : 0.38 + 0.23 * cos(phase * 3);
    g.stroke();
  }
  g.globalAlpha = 1;
  sign(g, ...corner(w, h), 64);
};

const DRAWS: Record<Cue, Draw> = { echo, orbit, iris, stars, contours };

/**
 * 演出を窓に出す。`before` (見分ける番号) があれば、その奥に置く。返す関数で、作品に戻す。
 *
 * 描く時計は出力窓のもの。操作画面のタブが裏に回っても、投影している窓が見えていれば動き続ける。
 */
export function showCue(
  output: Window,
  cue: Cue,
  size: { readonly width: number; readonly height: number },
  before: Node | null
): () => void {
  const canvas = output.document.createElement("canvas");
  canvas.className = "cast-cue";
  canvas.dataset.cue = cue;
  const ratio = Math.min(1, MAX_SIDE / Math.max(size.width, size.height));
  canvas.width = Math.max(1, Math.round(size.width * ratio));
  canvas.height = Math.max(1, Math.round(size.height * ratio));
  output.document.body.insertBefore(canvas, before);

  const g = canvas.getContext("2d");
  const motion = output.matchMedia("(prefers-reduced-motion: reduce)");
  let request = 0;
  let last = -Infinity;
  const draw = (now: number) => {
    request = output.requestAnimationFrame(draw);
    // 動きを減らす設定では、最初の絵のまま止めておく。
    if (g === null || now - last < FRAME_MS || (motion.matches && last >= 0))
      return;
    last = now;
    const scale = Math.min(canvas.width, canvas.height) / SHORT_SIDE;
    g.setTransform(scale, 0, 0, scale, 0, 0);
    const w = canvas.width / scale;
    const h = canvas.height / scale;
    g.clearRect(0, 0, w, h);
    DRAWS[cue](g, w, h, motion.matches ? 0 : now / 1000);
  };
  request = output.requestAnimationFrame(draw);

  return () => {
    canvas.dataset.leaving = "";
    output.setTimeout(() => {
      output.cancelAnimationFrame(request);
      canvas.remove();
    }, LEAVE_MS);
  };
}
