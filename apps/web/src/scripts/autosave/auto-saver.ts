/**
 * 編集したものを自動で送り、いまの状態を知らせる (#1463 / ADR 1461)。DOM には触らない。
 *
 * 何を送るかは、送る瞬間に `collect` に聞く。待っている間に元へ戻したら何も送らず、
 * 送っている間に変えた分は、その返事を待ってから最新の値で送る (並べて送ると、後から
 * 打ったものが先に着いて古い値で上書きされうる)。
 */

import type { SaveFailure, SaveResult } from "./save-request";

export type SaveState =
  /** 保存済み。`at` は、このページで最後に保存した時刻 (まだ保存していなければ null)。 */
  | { readonly status: "saved"; readonly at: number | null }
  /** 未保存。`invalid` は、値が直るまで送れない。 */
  | { readonly status: "dirty"; readonly invalid: boolean }
  | { readonly status: "saving"; readonly slow: boolean }
  /** 保存できない。直るまでこのまま。 */
  | { readonly status: "failed"; readonly failure: SaveFailure };

interface Ready {
  readonly kind: "ready";
  readonly send: () => Promise<SaveResult>;
  /** 送れた値を「保存済み」と覚える。 */
  readonly settled: () => void;
}

/** 送る瞬間の中身。 */
export type Collected =
  { readonly kind: "clean" } | { readonly kind: "invalid" } | Ready;

export interface AutoSaverOptions {
  readonly collect: () => Collected;
  readonly onState: (state: SaveState) => void;
}

/** 手が止まってから送るまで。作品名の自動保存 (`title-saver.ts`) と同じ。 */
export const IDLE_MS = 800;

/** 保存中と出し始めてから「時間がかかっている」と言うまで。 */
export const SLOW_MS = 5_000;

/** 自分でやり直す間隔。最後の値を続ける。 */
export const RETRY_MS = [3_000, 10_000, 30_000, 60_000] as const;

type Timer = ReturnType<typeof setTimeout>;

export class AutoSaver {
  readonly #collect: AutoSaverOptions["collect"];
  readonly #onState: AutoSaverOptions["onState"];
  #state: SaveState = { status: "saved", at: null };
  #timer: Timer | null = null;
  #sending = false;
  /** 送っている間に、もう一度送る理由ができた。 */
  #again = false;
  #failures = 0;
  #savedAt: number | null = null;
  /** 送っている 1 件。返事が来たら null に戻る。 */
  #flight: Promise<void> | null = null;
  /** `reset` のたびに進む。前の対象への返事を、今の対象の状態にしない。 */
  #generation = 0;
  #stopped = false;

  constructor(options: AutoSaverOptions) {
    this.#collect = options.collect;
    this.#onState = options.onState;
  }

  get state(): SaveState {
    return this.#state;
  }

  /**
   * 打っている途中の変更。手が止まってから送る。`idle` は、途中の形を残したくない欄
   * (タグ) で長くする。
   */
  touch(idle = IDLE_MS): void {
    if (this.#sending) {
      this.#again = true;
      return;
    }
    // 失敗の知らせは、次に送れるまで残す (打つたびに「未保存」へ戻すと、理由が読めない)。
    if (this.#state.status !== "failed") {
      this.#set({ status: "dirty", invalid: false });
    }
    // 上限が明けるまでは、手が止まっても送らない。
    if (this.#limited()) return;
    this.#schedule(idle);
  }

  /** 一区切りついた変更 (欄を離れた・選んだ・並べ替えた)。すぐ送る。 */
  commit(): void {
    if (this.#limited()) return;
    void this.#run(!this.#waiting());
  }

  /** 本人が「やり直す」を押した。 */
  retry(): void {
    void this.#run(true);
  }

  /** つながった・画面に戻ってきた。待っている失敗だけをやり直す。 */
  wake(): void {
    if (this.#state.status !== "failed" || this.#limited()) return;
    if (this.#state.failure.kind === "rejected") return;
    void this.#run(false);
  }

  /**
   * ページを離れる前に、送れるものを送る。まだ残るもの (送れない値・失敗・返事を待つ間の
   * 変更) があれば true。
   */
  leave(): boolean {
    if (this.#stopped) return false;
    const { status } = this.#state;
    if (status === "failed" || (this.#sending && this.#again)) return true;
    if (this.#sending) return false;
    const collected = this.#collect();
    if (collected.kind === "ready") void this.#run(true);
    return collected.kind === "invalid";
  }

  /** 残りをいま送り、返事を待つ。自前の出口で移る前に使う。投げない。 */
  async flush(): Promise<void> {
    while (this.#flight !== null) await this.#flight;
    if (this.#state.status === "dirty") await this.#run(true);
  }

  /** 編集の対象が替わった。残りの予約を捨て、保存済みから始める。 */
  reset(): void {
    this.#clear();
    this.#generation += 1;
    this.#flight = null;
    this.#sending = false;
    this.#again = false;
    this.#failures = 0;
    this.#savedAt = null;
    this.#set({ status: "saved", at: null });
  }

  /** これより後は何も送らない。残りを捨てて閉じるときに使う。 */
  stop(): void {
    this.reset();
    this.#stopped = true;
  }

  #limited(): boolean {
    return (
      this.#state.status === "failed" &&
      this.#state.failure.kind === "limited" &&
      Date.now() < this.#state.failure.until
    );
  }

  /**
   * 中身を直しても通らない失敗の最中か。その間は、送るたびに「保存中」へ切り替えない
   * (理由と「保存中」が交互に出て読めない)。
   */
  #waiting(): boolean {
    return (
      this.#state.status === "failed" && this.#state.failure.kind !== "rejected"
    );
  }

  #run(visible: boolean): Promise<void> {
    this.#clear();
    if (this.#stopped) return Promise.resolve();
    if (this.#sending) {
      this.#again = true;
      return Promise.resolve();
    }
    const collected = this.#collect();
    if (collected.kind === "clean") {
      if (this.#state.status !== "saved") {
        this.#failures = 0;
        this.#set({ status: "saved", at: this.#savedAt });
      }
      return Promise.resolve();
    }
    if (collected.kind === "invalid") {
      this.#set({ status: "dirty", invalid: true });
      return Promise.resolve();
    }
    const flight = this.#send(collected, visible).finally(() => {
      if (this.#flight === flight) this.#flight = null;
    });
    this.#flight = flight;
    return flight;
  }

  async #send(collected: Ready, visible: boolean): Promise<void> {
    const generation = this.#generation;

    this.#sending = true;
    this.#again = false;
    let slow: Timer | null = null;
    if (visible) {
      this.#set({ status: "saving", slow: false });
      slow = setTimeout(() => {
        if (generation === this.#generation) {
          this.#set({ status: "saving", slow: true });
        }
      }, SLOW_MS);
    }
    const result = await collected.send();
    if (slow !== null) clearTimeout(slow);
    if (generation !== this.#generation) return;
    this.#sending = false;

    if (!result.ok) {
      this.#fail(result.failure);
      return;
    }
    this.#failures = 0;
    collected.settled();
    this.#savedAt = Date.now();
    if (this.#again) {
      // 返事を待つ間に変えた分。打っている途中かもしれないので、手が止まるのを待つ。
      this.#again = false;
      this.#set({ status: "dirty", invalid: false });
      this.#schedule(IDLE_MS);
      return;
    }
    this.#set({ status: "saved", at: this.#savedAt });
  }

  #fail(failure: SaveFailure): void {
    this.#set({ status: "failed", failure });
    if (failure.kind === "limited") {
      this.#schedule(Math.max(0, failure.until - Date.now()));
      return;
    }
    if (failure.kind === "offline" || failure.kind === "server") {
      const wait = RETRY_MS[Math.min(this.#failures, RETRY_MS.length - 1)];
      this.#failures += 1;
      this.#schedule(wait ?? IDLE_MS);
      return;
    }
    // 断られた理由は、返事を待つ間に直されているかもしれない。
    if (failure.kind === "rejected" && this.#again) this.#schedule(IDLE_MS);
  }

  #schedule(wait: number): void {
    this.#clear();
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.#run(!this.#waiting());
    }, wait);
  }

  #clear(): void {
    if (this.#timer === null) return;
    clearTimeout(this.#timer);
    this.#timer = null;
  }

  #set(state: SaveState): void {
    this.#state = state;
    this.#onState(state);
  }
}
