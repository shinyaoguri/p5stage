/**
 * まとめて配るときの視点と、作品を当てる四角形 (#1400)。配置の計算は `lib/stages/spread.ts`。
 */

import type { CastPlacement, Point, Rect, Size } from "@p5stage/shared";

import type { Optics } from "../../lib/stages/calibrate";
import type { Vec3 } from "../../lib/stages/model";
import { seenIn, spread } from "../../lib/stages/spread";
import type { Venue } from "../../lib/stages/venue-view";

/** 視点を決めたときの、枠の幅か高さの、絵に対する割合。 */
const FIRST = 0.8;

export class SpreadView {
  readonly #venue: Venue;
  readonly #canvas: Size;
  #eye: Pick<Optics, "pos" | "rot" | "throwRatio">;
  #size: Size;
  /** 枠の中央と幅。どちらも絵の幅に対する割合で、絵の中央が原点。 */
  #at: Point = { x: 0, y: 0 };
  #wide = FIRST;
  #seen = new Set<string>();
  /** 手で足したか外した面。枠を動かしても残す。 */
  readonly #chosen = new Map<string, boolean>();

  constructor(venue: Venue, canvas: Size, eye: Optics, size: Size) {
    this.#venue = venue;
    this.#canvas = canvas;
    this.#eye = eye;
    this.#size = size;
    this.look(eye);
  }

  /** 視点を替えて、枠を真ん中に戻す。`whole` なら、枠を `eye` の画角の全体に合わせる。 */
  look({ pos, rot, throwRatio, shiftV }: Optics, whole = false): void {
    const { width, height } = this.#size;
    const { width: w, height: h } = this.#canvas;
    this.#wide = FIRST * Math.min(1, (height * w) / h / width);
    this.#at = { x: 0, y: whole ? (-shiftV * this.#wide * h) / w : 0 };
    this.#eye = {
      pos,
      rot,
      throwRatio: whole ? throwRatio * this.#wide : throwRatio,
    };
    this.settle();
  }

  /** 絵の大きさが変わった。枠は、幅に対する割合を保つ。 */
  fit(size: Size): void {
    this.#size = size;
  }

  get camera(): Optics {
    return { ...this.#eye, ...this.#size, shiftV: 0 };
  }

  /** 作品を当てる四角形。絵の画素。 */
  get frame(): Rect {
    const { width, height } = this.#size;
    const wide = this.#wide * width;
    const tall = (wide * this.#canvas.height) / this.#canvas.width;
    return {
      x: width / 2 + this.#at.x * width - wide / 2,
      y: height / 2 + this.#at.y * width - tall / 2,
      width: wide,
      height: tall,
    };
  }

  /** 作品の大きさ。絵の幅に対する %。 */
  get percent(): number {
    return Math.round(this.#wide * 100);
  }

  set percent(value: number) {
    this.#wide = Math.min(1.5, Math.max(0.05, value / 100));
  }

  /** 枠を、絵の画素で動かす。枠の中央は絵の中に留める。 */
  move({ x, y }: Point): void {
    const { width, height } = this.#size;
    const clamp = (n: number, edge: number) =>
      Math.min(edge, Math.max(-edge, n));
    this.#at = {
      x: clamp(this.#at.x + x / width, 0.5),
      y: clamp(this.#at.y + y / width, height / width / 2),
    };
  }

  /** 枠の隅が `to` に来るように、中央を動かさずに大きさを変える。縦横比は保つ。 */
  resize({ x, y }: Point): void {
    const { x: left, y: top, width, height } = this.frame;
    const far = Math.max(
      Math.abs(x - left - width / 2) / width,
      Math.abs(y - top - height / 2) / height
    );
    this.percent = this.#wide * far * 200;
  }

  /** 視点の位置を変えずに、向きを変える。 */
  turn({ x, y }: Point): void {
    const focal = this.#eye.throwRatio * this.#size.width;
    const [pitch, yaw, roll] = this.#eye.rot;
    const rot: Vec3 = [
      Math.min(1.5, Math.max(-1.5, pitch + y / focal)),
      yaw + x / focal,
      roll,
    ];
    this.#eye = { ...this.#eye, rot };
  }

  zoom(by: number): void {
    const throwRatio = Math.min(10, Math.max(0.2, this.#eye.throwRatio * by));
    this.#eye = { ...this.#eye, throwRatio };
  }

  /** 動かし終えた。見えている面を調べ直す。 */
  settle(): void {
    this.#seen = seenIn(this.#venue, this.camera, this.frame);
  }

  has(code: string): boolean {
    return this.#chosen.get(code) ?? this.#seen.has(code);
  }

  toggle(code: string): void {
    this.#chosen.set(code, !this.has(code));
  }

  get placements(): CastPlacement[] {
    const { surfaces } = this.#venue;
    return spread(
      this.#venue,
      this.camera,
      this.#canvas,
      this.frame,
      [...surfaces.keys()].filter((code) => this.has(code))
    );
  }
}
