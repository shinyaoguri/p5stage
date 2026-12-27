/**
 * コレクションのページの大きく見る枠で、作品を一定の間隔で順に替える (#920 / ADR 0140 決定 7)。
 *
 * 教室のスクリーンに映したまま、そのとき一覧に出ている作品 (絞り込みのチップに従う) を一覧の
 * 並びの順に回す。間隔は見る人がその場で選ぶ。ここには DOM に触らない時間の扱いだけを置き、
 * 枠のボタンと選択肢に繋ぐのは `scripts/studios/collection-rotation.ts`。
 *
 * - **手動を優先する** (ADR 0137 決定 2)。前 / 次で替えたら、その作品から数え直す (`restart`)
 * - **画面に出ていない間は数えない** (`suspend`)。タブを裏に回している間に作品を送り続けない。
 *   戻ったら、そのとき見せている作品から数え直す
 * - 枠を閉じたら止める (`stop`)。次に開いたときは、押すまで回らない
 */

import { collectionPageMessages } from "../i18n/collection-page";
import type { Locale } from "../i18n/locale";

/** 見る人が選べる間隔 (秒)。#920 の決定。 */
export const ROTATION_INTERVALS_SECONDS: readonly number[] = [10, 20, 30, 60];

/**
 * 既定の間隔 (秒)。コレクションの間隔 (#1435) があれば、`rotationIntervalDefault` に渡して既定にする。
 */
export const DEFAULT_ROTATION_INTERVAL_SECONDS = 20;

/**
 * 既定の間隔 (秒)。設定された値 (コレクションの再生設定) が正の整数ならそれを、無ければ
 * `DEFAULT_ROTATION_INTERVAL_SECONDS` を使う。
 */
export function rotationIntervalDefault(
  configured: number | null | undefined
): number {
  return typeof configured === "number" &&
    Number.isSafeInteger(configured) &&
    configured > 0
    ? configured
    : DEFAULT_ROTATION_INTERVAL_SECONDS;
}

/** 選択肢 (秒・短い順)。既定の値が選べる間隔に無ければ足す (設定された値を選び直せるように)。 */
export function rotationIntervalChoices(defaultSeconds: number): number[] {
  const choices = new Set([...ROTATION_INTERVALS_SECONDS, defaultSeconds]);
  return [...choices].sort((a, b) => a - b);
}

/**
 * 選択肢の値 (秒の文字列) を読む。正の整数でなければ null (選択肢の外の値で回さない)。
 */
export function parseRotationInterval(value: string): number | null {
  if (!/^[1-9][0-9]*$/.test(value)) return null;
  const seconds = Number(value);
  return Number.isSafeInteger(seconds) ? seconds : null;
}

/**
 * 今の作品を見せる長さ (秒。#1435)。見る人がその場で選んだ間隔を最優先し、無ければ主催が決めた
 * 作品ごとの長さ、それも無ければ既定の間隔。
 */
export function rotationSeconds(
  chosen: number | null,
  own: number | null,
  fallback: number
): number {
  return chosen ?? own ?? fallback;
}

/**
 * 順に替えるかどうか。
 *
 * - `off` … まだ回していない (枠を開いた直後・閉じた後)
 * - `running` … 回している
 * - `paused` … 見る人が一時停止した
 */
export type RotationState = "off" | "running" | "paused";

/** 回す / 止めるボタンの札。押したときに起きることを書く。 */
export function rotationToggleLabel(
  state: RotationState,
  locale: Locale
): string {
  const t = collectionPageMessages(locale);
  switch (state) {
    case "off":
      return t.rotate;
    case "running":
      return t.rotatePause;
    case "paused":
      return t.rotateResume;
  }
}

export interface RotationTimerOptions {
  /** 間隔 (ミリ秒)。 */
  readonly intervalMs: number;
  /** 間隔が経った。次の作品へ進める。 */
  advance(): void;
  /** 状態が替わった (ボタンの札を替える)。 */
  onState?(state: RotationState): void;
}

/**
 * 順に替える時間の扱い。1 回ずつ `setTimeout` を掛け直す (作品が替わるたびに数え直すため)。
 */
export class RotationTimer {
  readonly #advance: () => void;
  readonly #onState: ((state: RotationState) => void) | undefined;
  #intervalMs: number;
  #state: RotationState = "off";
  #suspended = false;
  #handle: ReturnType<typeof setTimeout> | null = null;

  constructor(options: RotationTimerOptions) {
    this.#intervalMs = options.intervalMs;
    this.#advance = options.advance;
    this.#onState = options.onState;
  }

  get state(): RotationState {
    return this.#state;
  }

  get intervalMs(): number {
    return this.#intervalMs;
  }

  /** 回し始める (一時停止からの再開も)。今の作品から数える。 */
  start(): void {
    if (this.#state === "running") return;
    this.#setState("running");
    this.#schedule();
  }

  /** 一時停止する。 */
  pause(): void {
    if (this.#state !== "running") return;
    this.#clear();
    this.#setState("paused");
  }

  /** 回していれば一時停止し、そうでなければ回す (ボタン・K キー)。 */
  toggle(): void {
    if (this.#state === "running") this.pause();
    else this.start();
  }

  /** 止める (枠を閉じた)。 */
  stop(): void {
    this.#clear();
    if (this.#state !== "off") this.#setState("off");
  }

  /**
   * 見せる作品が替わった (自動でも手動でも)。回していれば、その作品から数え直す。
   */
  restart(): void {
    if (this.#state === "running") this.#schedule();
  }

  /** 間隔を替える。回していれば、新しい間隔で今の作品から数え直す。 */
  setIntervalMs(intervalMs: number): void {
    this.#intervalMs = intervalMs;
    this.restart();
  }

  /** 画面に出ていない間は数えない (状態は変えない)。 */
  suspend(): void {
    this.#suspended = true;
    this.#clear();
  }

  /** 画面に戻った。回していれば、今の作品から数え直す。 */
  resume(): void {
    if (!this.#suspended) return;
    this.#suspended = false;
    this.restart();
  }

  #schedule(): void {
    this.#clear();
    if (this.#suspended) return;
    this.#handle = setTimeout(() => this.#fire(), this.#intervalMs);
  }

  #fire(): void {
    this.#handle = null;
    this.#advance();
    // 進めた先で `restart` が呼ばれていれば掛け直してある。呼ばれなかった (替わる先が
    // 無かった) ときも、回している間は数え続ける。
    if (this.#state === "running" && this.#handle === null) this.#schedule();
  }

  #clear(): void {
    if (this.#handle === null) return;
    clearTimeout(this.#handle);
    this.#handle = null;
  }

  #setState(state: RotationState): void {
    this.#state = state;
    this.#onState?.(state);
  }
}
