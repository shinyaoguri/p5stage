/**
 * 作品が止まらなくなった (無限ループに入った) ことに気付く (#586 / ADR 0007 の追記)。
 *
 * ランナーは作品と同じイベントループで動くので、作品が無限ループに入ると `ping` に返事が
 * できなくなる。読み込みが遅いだけ (CDN の p5.js など) なら返事は返る。この差で見分ける。
 *
 * 常時は尋ねない。尋ねるのは作者が実行・停止を押したときから、その実行が画面に出て落ち着く
 * までの間だけ。画面に出た後で無限ループに入った作品は、次に実行か停止を押したとき —
 * 作者が「効かない」と気付くのと同じとき — に気付く。
 *
 * ランナーがつながらないことも見る ({@link StallWatch.loading})。止まらなくなった作品の
 * プロセスが残っていると、同じ実行オリジンのランナーは読み込めない (#681)。
 *
 * DOM に依らない。送ることと知らせることは {@link PreviewHost} が渡す。
 */

/** 返事を確かめ、次を尋ねる間隔。 */
export const PING_INTERVAL_MS = 2_000;

/**
 * 返事が無いまま「止まらなくなった」とみなすまでの長さ。
 *
 * `setup()` で重い計算をする作品は、止まっていなくても数秒は返事ができない。それより長く取る。
 * 実行を押してからの合計は 10 秒ほど (画面が動かないのを待っていられる長さ) に収める。これより
 * 長く計算する作品には早とちりで知らせるが、計算が終われば返事が届いて知らせは消える。
 */
export const STALLED_AFTER_MS = 8_000;

/**
 * ランナーがつながらないまま「止まらなくなった」とみなすまでの長さ。回線が遅いだけのことも
 * あるので長めに取る。つながれば取り下げる。
 */
export const LOAD_STALLED_AFTER_MS = 10_000;

/**
 * 1 回の実行で尋ねる回数の上限 (約 1 分)。画面に出ないまま終わる実行 (`index.html` が無い・
 * CDN が答えない) で、尋ね続けないようにする。
 */
const MAX_PINGS_PER_RUN = 30;

/** 時計と表示状態 (差し替えはテスト用)。 */
export interface StallClock {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  /** ページが見えているか。 */
  visible(): boolean;
}

const realClock: StallClock = {
  now: () => performance.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as number),
  visible: () => document.visibilityState === "visible",
};

export interface StallWatchOptions {
  /** ランナーに `ping` を送る。 */
  ping(): void;
  /** 止まらなくなった (true)・また応えるようになった (false)。変わったときだけ呼ぶ。 */
  onChange(stalled: boolean): void;
  readonly clock?: StallClock;
}

export class StallWatch {
  readonly #options: StallWatchOptions;
  readonly #clock: StallClock;
  #stalled = false;
  /**
   * 返事を待っている `ping` に (つながるのを待つ間は、つながることに)、返事が無いまま
   * 過ぎた長さ。待っていなければ null。
   *
   * 待つのは常に 1 通だけ。固まったランナーの受信箱に溜めず、実行を何度押されても
   * 数え直さない (押すたびに数え直すと、急いで押し続ける人にはいつまでも知らせが出ない)。
   */
  #silentMs: number | null = null;
  /** `#silentMs` がこれを超えたら知らせる。 */
  #limitMs = STALLED_AFTER_MS;
  /** あと何回尋ねるか。 */
  #pingsLeft = 0;
  #timer: unknown = null;
  #lastTick = 0;

  constructor(options: StallWatchOptions) {
    this.#options = options;
    this.#clock = options.clock ?? realClock;
  }

  /** ランナーを読み込み始めた。つながる ({@link cancel}) まで待つ。 */
  loading(): void {
    this.#pingsLeft = 0;
    this.#silentMs = 0;
    this.#limitMs = LOAD_STALLED_AFTER_MS;
    this.#schedule();
  }

  /** 実行を送った。画面に出る ({@link rendered}) まで尋ね続ける。 */
  ran(): void {
    this.#pingsLeft = MAX_PINGS_PER_RUN;
    if (this.#silentMs === null) this.#ping();
  }

  /** 停止を送った。受け取れる状態かを 1 度だけ尋ねる。 */
  stopped(): void {
    this.#pingsLeft = 1;
    if (this.#silentMs === null) this.#ping();
  }

  /**
   * 最後に送った実行が画面に出た。間を置いてもう 1 度だけ尋ねる — 無限ループに入るのは、
   * 最初の描画より後 (`draw()` の途中・p5 2 系の非同期の `setup()`) のこともある。
   */
  rendered(): void {
    this.#pingsLeft = 1;
    this.#answered();
  }

  /** `ping` の返事が届いた。 */
  ponged(): void {
    if (this.#silentMs === null) return;
    this.#answered();
  }

  /** 相手のランナーが替わった (つながった・読み込み直した・閉じた)。知らせも取り下げる。 */
  cancel(): void {
    this.#pingsLeft = 0;
    this.#answered();
  }

  #answered(): void {
    this.#silentMs = null;
    this.#clearTimer();
    if (this.#pingsLeft > 0) this.#schedule();
    this.#setStalled(false);
  }

  #ping(): void {
    this.#pingsLeft -= 1;
    this.#silentMs = 0;
    this.#limitMs = STALLED_AFTER_MS;
    this.#schedule();
    this.#options.ping();
  }

  readonly #tick = (): void => {
    this.#timer = null;
    if (this.#silentMs === null) {
      this.#ping();
      return;
    }
    const elapsed = this.#clock.now() - this.#lastTick;
    /*
     * 数えるのは、ページが見えていて時計がふつうに進んでいる間だけ。裏のタブでは本体の
     * タイマーも作品の計算も遅くなり、端末の休止から戻った直後は、届いているはずの返事より
     * 先にこのタイマーが走る。どちらも作品が止まらなくなったからではないので数え直す。
     */
    const trustworthy =
      this.#clock.visible() && elapsed <= PING_INTERVAL_MS * 2;
    this.#silentMs = trustworthy ? this.#silentMs + elapsed : 0;
    if (this.#silentMs < this.#limitMs) {
      this.#schedule();
      return;
    }
    // ここからは待つだけ。返事が届けば取り下げる。
    this.#setStalled(true);
  };

  #schedule(): void {
    this.#clearTimer();
    this.#lastTick = this.#clock.now();
    this.#timer = this.#clock.setTimeout(this.#tick, PING_INTERVAL_MS);
  }

  #clearTimer(): void {
    if (this.#timer === null) return;
    this.#clock.clearTimeout(this.#timer);
    this.#timer = null;
  }

  #setStalled(stalled: boolean): void {
    if (stalled === this.#stalled) return;
    this.#stalled = stalled;
    this.#options.onChange(stalled);
  }
}
