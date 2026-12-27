/** 幕間の見本。作品のコード・画素・描画ループには依存しない。 */
type Context = CanvasRenderingContext2D;
type Palette = {
  ink: string;
  ice: string;
  mint: string;
  gold: string;
  paper: string;
};
const { sin, cos, exp } = Math;

// 星の位置は小さな見本でも全画面でも同じ。毎フレーム乱数を引くと瞬いてしまう。
const dust = Array.from({ length: 1800 }, (_, i) => ({
  u: (i * 0.61803399) % 1,
  v: sin(i * 421.7) * cos(i * 17.3),
  phase: i * 3.87,
  size: 0.65 + (i % 11) / 9,
}));

function stars(ctx: Context, w: number, h: number, t: number, p: Palette) {
  const sky = ctx.createLinearGradient(0, 0, w, h);
  sky.addColorStop(0, p.ice);
  sky.addColorStop(0.5, p.paper);
  sky.addColorStop(1, p.mint);
  const river = (u: number) =>
    h *
    (0.72 -
      0.45 * u +
      0.12 * sin(6 * u + t * 0.18) +
      0.055 * cos(11 * u - t * 0.24));
  // 星雲のほのかな色と星屑を同じ流れに沿わせる。
  for (let i = 0; i < 10; i++) {
    const u = (i + 0.5) / 10;
    const x = u * w,
      y = river(u);
    const radius = Math.min(w, h) * (0.26 + 0.07 * sin(t * 0.22 + i));
    const mist = ctx.createRadialGradient(x, y, 0, x, y, radius);
    mist.addColorStop(0, i % 3 === 0 ? p.mint : p.ice);
    mist.addColorStop(1, "transparent");
    ctx.globalAlpha = 0.11;
    ctx.fillStyle = mist;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }
  ctx.fillStyle = sky;
  for (const { u, v, phase, size } of dust) {
    const x = u * w + 8 * sin(t * 0.11 + phase);
    const y =
      phase % 5 < 1
        ? h * (v + 0.5)
        : river(u) + v * h * (0.44 + 0.12 * sin(phase + t * 0.25));
    ctx.globalAlpha = 0.58 + 0.28 * cos(t * 0.48 + phase);
    ctx.fillRect(x, y, size, size);
  }

  // 粒が別々の速さで星へ寄り、近くの星同士が結ばれ、また散っていく。
  for (let group = 0; group < 5; group++) {
    const u = (group + 0.5) / 5;
    const cx = u * w + 22 * cos(group * 7 + t * 0.17);
    const cy = river(u) + 48 * sin(group * 4 + t * 0.22);
    const pulse = 0.5 + 0.5 * cos(t * 0.55 + group * 2.6);
    const spread = Math.min(w * 0.105, h * 0.155);
    ctx.strokeStyle = sky;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let k = 0; k < 8; k++) {
      const angle = k * (1.55 + group * 0.28) + group * 5 + t * 0.065;
      const radius =
        spread * Math.sqrt(k / 7) * (1 + 0.19 * sin(k * 3 + t * 0.32));
      const x = cx + radius * cos(angle);
      const y = cy + radius * sin(angle);
      ctx.lineTo(x, y);
      ctx.fillStyle = k === 0 ? p.gold : p.paper;
      ctx.globalAlpha = 0.86;
      const r = k === 0 ? 3.8 : 1.9;
      ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
      if (k === 0) {
        ctx.fillRect(x - 12, y - 0.5, 24, 1);
        ctx.fillRect(x - 0.5, y - 12, 1, 24);
      }
      for (let j = 0; j < 20; j++) {
        const a = angle + j * 2.4 + t * (0.25 + 0.009 * j);
        const d = (j + 2) * (0.44 + 3.8 * (1 - pulse));
        ctx.globalAlpha = (1 - j / 24) * 0.72;
        ctx.fillRect(x + d * cos(a), y + d * sin(a), 2, 2);
      }
    }
    ctx.globalAlpha = 0.16 + 0.78 * pulse * pulse;
    ctx.stroke();
  }
}

function contours(ctx: Context, w: number, h: number, t: number, p: Palette) {
  const color = ctx.createLinearGradient(0, 0, w, h);
  color.addColorStop(0, p.mint);
  color.addColorStop(0.42, p.ice);
  color.addColorStop(0.68, p.paper);
  color.addColorStop(1, p.gold);
  ctx.lineJoin = "round";
  ctx.fillStyle = p.ink;
  ctx.strokeStyle = color;
  // 奥から順に尾根の下を塗る。手前の山が後ろの線を隠し、山の重なりに奥行きが出る。
  const rows = 76;
  for (let row = 0; row <= rows; row++) {
    const z = row / rows;
    const phase = z * 5 + t * 0.24;
    const left = 0.3 + 0.12 * sin(phase);
    const right = 0.71 + 0.08 * cos(phase * 0.81);
    const swell = 0.25 + 0.13 * cos(phase * 1.4);
    ctx.beginPath();
    for (let i = 0; i <= 220; i++) {
      const u = i / 220;
      const x = u + 0.018 * sin(u * 17 + phase);
      const peaks =
        swell * exp(-62 * (x - left) ** 2) +
        (0.52 - swell) * exp(-45 * (x - right) ** 2);
      const ripple =
        0.043 * sin(x * 13 + phase * 1.8) + 0.018 * sin(x * 31 - phase * 2);
      const y = 0.41 + z * 0.79 - peaks + ripple;
      ctx.lineTo(u * w, y * h);
    }
    ctx.lineTo(w, h * 2);
    ctx.lineTo(0, h * 2);
    ctx.globalAlpha = 1;
    ctx.fill();
    ctx.lineWidth = row % 6 === 0 ? 2 : 1;
    ctx.globalAlpha = row % 6 === 0 ? 0.95 : 0.38 + 0.23 * cos(phase * 3);
    ctx.stroke();
  }
}

/** 画面に入った見本だけを動かす。全画面の複製は、切り替えた時点で監視も止める。 */
export function mountArt(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const styles = getComputedStyle(canvas);
  const token = (name: string) => styles.getPropertyValue("--" + name).trim();
  const palette = {
    ink: token("ink"),
    ice: token("info"),
    mint: token("accent"),
    gold: token("warn"),
    paper: token("paper"),
  };
  const paint = canvas.dataset.art === "stars" ? stars : contours;
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  let visible = false;
  let frame = 0;
  let last = 0;
  const gallery = canvas.closest("[data-option]") !== null;

  function draw(now: number) {
    if (!ctx) return;
    const scale = Math.min(canvas.width, canvas.height) / 640;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const w = canvas.width / scale,
      h = canvas.height / scale;
    ctx.globalAlpha = 1;
    ctx.fillStyle = palette.ink;
    ctx.fillRect(0, 0, w, h);
    paint(ctx, w, h, now / 1000, palette);
    last = now;
  }
  function tick(now: number) {
    if (
      now - last >= 1000 / 30 &&
      !(gallery && document.fullscreenElement) &&
      !canvas.closest("[data-visible], [data-black]")
    )
      draw(now);
    frame = requestAnimationFrame(tick);
  }
  function refresh() {
    cancelAnimationFrame(frame);
    if (!visible || !canvas.clientHeight || !canvas.clientWidth) return;
    const ratio = Math.min(
      devicePixelRatio,
      2048 / Math.max(canvas.clientWidth, canvas.clientHeight)
    );
    canvas.width = Math.max(1, Math.round(canvas.clientWidth * ratio));
    canvas.height = Math.max(1, Math.round(canvas.clientHeight * ratio));
    draw(motion.matches ? 0 : performance.now());
    if (!motion.matches) frame = requestAnimationFrame(tick);
  }

  const resize = new ResizeObserver(refresh);
  const observer = new IntersectionObserver((entries) => {
    // 重いときは出入りがまとめて届く。今の状態は最後の 1 件。
    visible = entries.at(-1)?.isIntersecting === true;
    refresh();
  });
  resize.observe(canvas);
  observer.observe(canvas);
  motion.addEventListener("change", refresh);
  return () => {
    cancelAnimationFrame(frame);
    resize.disconnect();
    observer.disconnect();
    motion.removeEventListener("change", refresh);
  };
}
