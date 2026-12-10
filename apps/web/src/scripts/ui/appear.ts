/**
 * 出現の動き「十字 → 線 → 中身」の再生 (ADR 0064 追記「動き」)。
 *
 * 時刻表は `lib/ui/appear-schedule.ts`、動かす部品は `frame.ts` が描いた SVG。
 * 1 つの箱 (メニュー・ダイアログ) に 1 つの `Appearance` を付け、Web Animations で動かす。
 *
 * - **閉じる・取り消す側は待たせない**。開き切っていれば閉じるのは即時。開いている途中で
 *   閉じたら、同じ動きを 4 倍の速さで逆に戻してから隠す
 * - ただし `animateClose` を渡した箱 (メニュー、#499) は、開き切っていても同じ動きを
 *   等速で逆に再生してから隠す。開く動きが短い (200ms) ので、閉じる側も同じ長さでそろえる
 * - **連打で積まない**。動きは常に 1 組だけで、逆に戻している途中で開き直したら、
 *   その同じ組を前向きに戻す (作り直さない)
 * - 動きが終わったら止めて (`cancel`) CSS の状態へ返す。開いたままの箱に動きを残さない
 * - **動きを減らす設定では何も動かさず**、すぐ出してすぐ隠す
 */

import {
  appearDuration,
  appearSchedule,
  type AppearPart,
  type AppearStep,
} from "../../lib/ui/appear-schedule";
import type { FrameParts } from "./frame";
import { prefersReducedMotion } from "./reduced-motion";

/** 開く途中で閉じたときに逆へ戻す速さ。880ms の動きでも 220ms で戻り切る。 */
export const REVERSE_RATE = 4;

export interface AppearanceOptions {
  /** 枠の部品 (`drawFrame` の戻り値の `parts`)。 */
  readonly frame: FrameParts;
  /** 項目ごとにずらして出す中身。開くたびに数え直す (出し入れされる項目があるため)。 */
  readonly items: () => readonly Element[];
  /** 時刻表に掛ける倍率 (既定 1)。ダイアログは `DIALOG_RATE` で半分の長さにする。 */
  readonly rate?: number;
  /** 全体の長さ (ms)。渡すと `rate` の代わりに、項目数によらずこの長さで出揃う。メニューは `MENU_DURATION`。 */
  readonly duration?: number;
  /**
   * 開き切っていても、閉じるとき動きを等速で逆に再生する (既定 false = 即時に隠す)。
   * 開く途中で閉じたときも 4 倍速ではなく等速で戻す。開く動きが短い箱 (メニュー) だけに使う。
   */
  readonly animateClose?: boolean;
}

export class Appearance {
  readonly #frame: FrameParts;
  readonly #items: () => readonly Element[];
  readonly #rate: number;
  readonly #duration: number | undefined;
  readonly #animateClose: boolean;
  #animations: Animation[] = [];
  /** 逆に戻している途中なら、戻り切ったときに呼ぶ後始末。 */
  #onClosed: (() => void) | null = null;
  /** 状態が変わるたびに進める。古い `finished` の待ちが後から届いても無視する。 */
  #generation = 0;

  constructor(options: AppearanceOptions) {
    this.#frame = options.frame;
    this.#items = options.items;
    this.#rate = options.rate ?? 1;
    this.#duration = options.duration;
    this.#animateClose = options.animateClose ?? false;
  }

  /** 動いている途中か (閉じる途中を含む)。 */
  get isAnimating(): boolean {
    return this.#animations.length > 0;
  }

  /**
   * 現れる。箱はもう見えている (`hidden` を外した・`showModal()` した) こと。
   *
   * 逆に戻している途中なら、同じ組をそこから前向きに戻す。
   */
  open(): void {
    if (prefersReducedMotion()) {
      this.stop();
      return;
    }
    if (this.#onClosed !== null && this.#animations.length > 0) {
      this.#onClosed = null;
      for (const animation of this.#animations) {
        animation.updatePlaybackRate(1);
        animation.play();
      }
      this.#settle();
      return;
    }
    this.stop();
    this.#animations = this.#build();
    this.#settle();
  }

  /**
   * 隠れる。`hide` は箱を実際に隠す処理 (`hidden = true` など)。
   *
   * 開き切っていれば (動きが無ければ) すぐ呼ぶ。開く途中なら逆に戻し切ってから呼ぶ。
   * `animateClose` の箱は、開き切っていても動きを終わりから逆に再生し切ってから呼ぶ。
   */
  close(hide: () => void): void {
    if (this.#onClosed !== null) {
      // もう閉じている途中。後始末だけ差し替える (動きは積まない)。
      this.#onClosed = hide;
      return;
    }
    if (prefersReducedMotion()) {
      this.stop();
      hide();
      return;
    }
    if (this.#animations.length === 0 && this.#animateClose) {
      // 開き切っている。動きを作り直し、終わりの状態から逆に再生する。
      this.#animations = this.#build();
      for (const animation of this.#animations) {
        animation.pause();
        animation.currentTime =
          animation.effect?.getComputedTiming().endTime ?? 0;
      }
    }
    const elapsed = this.#elapsed();
    if (elapsed === null || elapsed <= 0) {
      this.stop();
      hide();
      return;
    }
    this.#onClosed = hide;
    const rate = this.#animateClose ? -1 : -REVERSE_RATE;
    for (const animation of this.#animations) {
      animation.updatePlaybackRate(rate);
      animation.play();
    }
    this.#settle();
  }

  /** 動きをすべて止めて CSS の状態へ返す (閉じる途中の後始末は呼ばない)。 */
  stop(): void {
    this.#generation++;
    this.#onClosed = null;
    const animations = this.#animations;
    this.#animations = [];
    for (const animation of animations) animation.cancel();
  }

  /** 組のいまの時刻 (ms)。どの動きも同じ時刻から始めるので、1 つ目を見れば足りる。 */
  #elapsed(): number | null {
    const time = this.#animations[0]?.currentTime ?? null;
    return typeof time === "number" ? time : null;
  }

  /** 組の全部が終わったら (前向きなら開き切った・逆向きなら戻り切った) 後始末をする。 */
  #settle(): void {
    const generation = ++this.#generation;
    const animations = this.#animations;
    Promise.all(animations.map((animation) => animation.finished)).then(
      () => {
        if (generation !== this.#generation) return;
        const onClosed = this.#onClosed;
        // 先に隠してから止める。逆の順だと、止めた瞬間に中身が一度見えてしまう。
        onClosed?.();
        this.stop();
      },
      // 止めた (`cancel`) ときは `finished` が拒否される。止めた側が後始末を持つ。
      () => undefined
    );
  }

  #build(): Animation[] {
    const items = this.#items();
    const steps = appearSchedule(items.length, {
      rate: this.#rate,
      duration: this.#duration,
    });
    const animations: Animation[] = [];
    // 動きの長さをそろえる (`endDelay`)。逆に戻すとき全部が同時に 0 へ着き、
    // 組の時刻を 1 つ目の動きから読める。
    const total = appearDuration(steps);
    for (const step of steps) {
      for (const [target, keyframes, easing] of this.#targets(step, items)) {
        const timing: KeyframeAnimationOptions = {
          delay: step.delay,
          duration: step.duration,
          endDelay: total - step.delay - step.duration,
          easing,
          // 出番の前は始めの状態 (見えない) で待ち、終わったら止めるまで終わりの状態を保つ。
          fill: "both",
        };
        animations.push(target.animate(keyframes, timing));
      }
    }
    return animations;
  }

  /** 時刻表の 1 行を、動かす要素と keyframes に直す。不透明度は常に等速。 */
  #targets(
    step: AppearStep,
    items: readonly Element[]
  ): Array<[Element, Keyframe[], string]> {
    const part: AppearPart = step.part;
    switch (part.kind) {
      case "cross": {
        const cross = this.#frame.crosses[part.corner];
        return [
          [
            cross,
            [{ transform: "scale(0)" }, { transform: "scale(1)" }],
            step.easing,
          ],
          [cross, [{ opacity: 0 }, { opacity: 1 }], "linear"],
        ];
      }
      case "line": {
        const line = this.#frame.lines[part.side];
        if (line === undefined) return [];
        return [
          [
            line,
            [{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }],
            step.easing,
          ],
        ];
      }
      case "ground":
        return [
          [this.#frame.ground, [{ opacity: 0 }, { opacity: 1 }], "linear"],
        ];
      case "item": {
        const item = items[part.index];
        if (item === undefined) return [];
        return [[item, [{ opacity: 0 }, { opacity: 1 }], "linear"]];
      }
    }
  }
}

/** 見えている (箱を占めている) 要素だけを残す。`hidden` や畳まれた項目は数えない。 */
export function visibleElements(elements: Iterable<Element>): Element[] {
  return Array.from(elements).filter(
    (element) => element.getClientRects().length > 0
  );
}
