/**
 * テスト図形だけを映す窓 (ADR 1122)。作品は動かさないので、Cast の出力窓と違って受け側を挟まず、
 * 編集画面が自分のオリジンの空の窓へ直接描く。
 */
import { add } from "./distances";
import type { Pixel } from "../../lib/stages/calibrate";
import type { Place } from "../../lib/stages/screens";

export type Pattern = "cross" | "outline" | "grid" | "black" | "number";
export interface Picture {
  title: string;
  width: number;
  height: number;
  pattern: Pattern;
  cross: Pixel | null;
  label: string;
  lines: [Pixel, Pixel][];
  /** 合わせ終えた角。今の角より小さく描く。 */
  marks?: { px: Pixel; label: string; doubt?: boolean }[];
  /** 今の物でない物の輪郭。暗く描く。 */
  others?: [Pixel, Pixel][];
}

const WATCH_MS = 500;

export class TestOutput {
  #window: Window | null = null;
  #canvas: HTMLCanvasElement | null = null;
  #timer = 0;
  #picture: Picture | null = null;
  #seen = "";

  constructor(
    private readonly events: {
      /** 窓の大きさが変わったか、閉じられた。 */
      onChange(): void;
      onMove(px: Pixel): void;
      onKeydown(event: KeyboardEvent): void;
    }
  ) {}

  get isOpen() {
    return this.#window !== null;
  }
  /** 窓の中の、実際の画素の数。 */
  get size(): Pixel | null {
    const w = this.#window;
    return (
      w && [
        Math.round(w.innerWidth * w.devicePixelRatio),
        Math.round(w.innerHeight * w.devicePixelRatio),
      ]
    );
  }

  /** 全画面になっているか。 */
  get full() {
    return !!this.#window?.document.fullscreenElement;
  }

  /** 開く。操作 (クリック) の中で呼ぶ。塞がれたら false。`at` は出す画面の場所。 */
  open(at?: Place) {
    if (this.#window) {
      this.#window.focus();
      return true;
    }
    const { width, height } = at ?? { width: 960, height: 540 };
    const spot = at ? `,left=${at.left},top=${at.top}` : "";
    const w = window.open(
      "",
      "_blank",
      `popup,width=${width},height=${height}${spot}`
    );
    if (!w) return false;
    this.#window = w;
    const { document: doc } = w;
    const { style } = doc.body;
    style.margin = "0";
    style.background = "#000";
    style.overflow = "hidden";
    const canvas = doc.createElement("canvas");
    canvas.style.display = "block";
    canvas.style.width = "100vw";
    canvas.style.height = "100vh";
    canvas.style.cursor = "none";
    canvas.style.touchAction = "none";
    add(doc.body, canvas);
    this.#canvas = canvas;
    const move = (e: PointerEvent) => {
      if (!this.#picture || !(e.buttons & 1)) return;
      const { width, height } = this.#picture;
      this.events.onMove([
        (e.clientX / w.innerWidth) * width,
        (e.clientY / w.innerHeight) * height,
      ]);
    };
    canvas.addEventListener("pointerdown", (e) => {
      canvas.setPointerCapture(e.pointerId);
      // 全画面にするダブルクリックで、合わせた十字を飛ばさない。
      if (e.detail < 2 && doc.fullscreenElement) move(e);
    });
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("dblclick", () => {
      if (doc.fullscreenElement) void doc.exitFullscreen();
      else void doc.documentElement.requestFullscreen();
    });
    doc.addEventListener("keydown", (e) => this.events.onKeydown(e));
    this.#timer = window.setInterval(() => this.#watch(), WATCH_MS);
    this.#watch();
    return true;
  }

  close() {
    this.#window?.close();
    this.#forget();
  }

  draw(picture: Picture | null) {
    this.#picture = picture;
    const canvas = this.#canvas;
    if (!canvas || !this.#window) return;
    const { width, height } = picture ?? { width: 16, height: 9 };
    // 大きさを入れ直すと、消えて黒になる。
    canvas.width = width;
    canvas.height = height;
    this.#window.document.title = picture?.title ?? "";
    const g = canvas.getContext("2d");
    if (g && picture) paint(g, picture);
  }

  #watch() {
    if (!this.#window || this.#window.closed) {
      this.#forget();
      return this.events.onChange();
    }
    const now = String(this.size);
    if (now === this.#seen) return;
    this.#seen = now;
    this.events.onChange();
  }
  #forget() {
    window.clearInterval(this.#timer);
    this.#window = null;
    this.#canvas = null;
    this.#seen = "";
  }
}

function paint(g: CanvasRenderingContext2D, picture: Picture) {
  const { width, height, pattern, cross, label, lines } = picture;
  g.fillStyle = "#000";
  g.fillRect(0, 0, width, height);
  if (pattern === "black") return;
  g.strokeStyle = "#fff";
  g.fillStyle = "#fff";
  g.lineWidth = Math.max(1, Math.round(height / 540));
  const line = (a: Pixel, b: Pixel) => {
    g.beginPath();
    g.moveTo(...a);
    g.lineTo(...b);
    g.stroke();
  };
  if (pattern === "grid") {
    // 端まで映っているかと、縦横の比を見る。
    const step = height / 9;
    for (let x = (width / 2) % step; x < width; x += step)
      line([x, 0], [x, height]);
    for (let y = (height / 2) % step; y < height; y += step)
      line([0, y], [width, y]);
    g.strokeRect(0.5, 0.5, width - 1, height - 1);
    return;
  }
  /** 番号の付いた十字。arm は線の長さ。 */
  const crossAt = ([x, y]: Pixel, name: string, arm: number) => {
    // 中心の 1 画素が見えるよう、線は 1 px で描く。
    g.lineWidth = 1;
    const at = (n: number) => Math.floor(n) + 0.5;
    line([at(x) - arm, at(y)], [at(x) + arm, at(y)]);
    line([at(x), at(y) - arm], [at(x), at(y) + arm]);
    g.beginPath();
    g.arc(at(x), at(y), arm / 2, 0, Math.PI * 2);
    g.stroke();
    g.font = `600 ${Math.round(height / 28)}px system-ui, sans-serif`;
    const right = x < width - arm * 2;
    const low = y < arm * 1.5;
    g.textAlign = right ? "left" : "right";
    g.textBaseline = low ? "top" : "bottom";
    g.fillText(
      name,
      x + (right ? arm / 2 : -arm / 2),
      y + (low ? arm / 2 : -arm / 2)
    );
  };
  if (pattern === "number") {
    // どの出力がどこに出ているかと、上下を見る。
    g.lineWidth *= 2;
    const w = g.lineWidth;
    g.strokeRect(w / 2, w / 2, width - w, height - w);
    g.font = `700 ${Math.round(height * 0.5)}px system-ui, sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(label, width / 2, height * 0.58);
    g.beginPath();
    g.moveTo(width / 2, height * 0.08);
    g.lineTo(width / 2 + height * 0.07, height * 0.2);
    g.lineTo(width / 2 - height * 0.07, height * 0.2);
    g.fill();
    return;
  }
  g.strokeStyle = "#555";
  for (const [a, b] of picture.others ?? []) line(a, b);
  g.strokeStyle = "#fff";
  for (const [a, b] of lines) line(a, b);
  for (const { px, label: name } of picture.marks ?? [])
    crossAt(px, name, height / 28);
  if (cross) crossAt(cross, label, height / 12);
}
