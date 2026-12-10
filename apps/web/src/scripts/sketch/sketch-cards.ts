/**
 * 作品ページの版と反応の札を、手を動かした時だけ出す (#505 / ADR 0079 決定 4)。
 *
 * 作品ページは作品を全面に描き、版のシークバー (左下) と送るボタン (右下) を札で載せる。
 * 札が出続けると作品の邪魔になるので、見る人が手を動かした時だけ出し、しばらく何も
 * 無ければ消す (動画の再生画面の操作列と同じ作り)。
 *
 * - 出す: 本体の文書の上でポインタが画面上で動いた・押した・キーを押した・札に
 *   フォーカスが入った。作品の上の動きは本体に届かない (別オリジン — 要件 5.1) ので、
 *   ランナーが `activity` で知らせる (`sketchActivity` を外から呼ぶ)。タッチ端末では 1 回の
 *   タップがそのまま `pointerdown` になる。タップは作品にもそのまま届く (区別しない)
 * - 消さない: 札の上にマウスが乗っている・札の中をキーボードで操作している
 *   (`:focus-visible`)・札を押している (つまみを掴んでいる) 間。乗っているかは `:hover` で
 *   見るが、作品の上にいると知らされている間は見ない (`pointerInSketch` — #527)
 * - 届いたリアクションの流れ (`.reaction-feed`) は札に数えない。いま起きていることなので、
 *   手を動かしていなくても出す
 * - 左上の札 (過去の版・凍結・出せない理由) も数えない。普段と違う状態の知らせで、
 *   消すと気付けない
 *
 * 状態の正本はこのクラスで、画面には `.sketch-page[data-cards]` (`shown` / `hidden`) として
 * 出す。消えた札は見えないだけでなく押せない (`pointer-events: none` — 見えない送るボタンを
 * タップで押してしまわないように)。キーボードでは消えた札にも入れ、入れば出る。
 * 見た目と出し入れの動きは styles/sketch-view.css。
 */

/** 最後に手が動いてから札を消すまで (ミリ秒)。 */
export const CARDS_IDLE_MS = 3000;

/** 出し入れする札。JS が後から組む (送るボタンはライブに繋がってから) ので、毎回引く。 */
const CARD_SELECTOR = "#sketch-scrub, #reaction-picker";

export interface CardsPresenceOptions {
  /** 最後に手が動いてから消すまで (ミリ秒)。 */
  readonly idleMs: number;
  /** 出す・消すを画面へ写す。 */
  render(shown: boolean): void;
  /** いま消してはいけないか (乗っている・操作している・掴んでいる)。 */
  isPinned(): boolean;
}

/**
 * 札の出し入れの時間の判断。DOM を知らない (単体テストで時計を進めて確かめる)。
 *
 * 開いた時点では出しておく。初めて見る人が、札があること (版を行き来できる・反応を
 * 送れる) に気付けるように。
 */
export class CardsPresence {
  readonly #options: CardsPresenceOptions;
  #shown = true;
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: CardsPresenceOptions) {
    this.#options = options;
    this.#options.render(true);
    this.#arm();
  }

  get shown(): boolean {
    return this.#shown;
  }

  /** 手が動いた。出して、消すまでの時間を数え直す。 */
  wake(): void {
    if (!this.#shown) {
      this.#shown = true;
      this.#options.render(true);
    }
    this.#arm();
  }

  /** 数えるのをやめ、出した状態に戻す。 */
  dispose(): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    this.#shown = true;
    this.#options.render(true);
  }

  #arm(): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#expire(), this.#options.idleMs);
  }

  #expire(): void {
    this.#timer = null;
    // 消してはいけない間は、もう一回り待つ。離れたら次の動きか、この見直しで消える。
    if (this.#options.isPinned()) {
      this.#arm();
      return;
    }
    this.#shown = false;
    this.#options.render(false);
  }
}

export interface ScreenPoint {
  readonly screenX: number;
  readonly screenY: number;
}

/**
 * ポインタが前回から画面上で動いたか。
 *
 * Chrome はスクロールで下の要素が入れ替わると、座標の変わらない `pointermove` を
 * 合成する (エディタの帯の `pointerMoved` と同じ事情)。重ねたコードを読み進めるだけで
 * 札が出ないよう、座標を比べる。初めての位置は「動いた」と数える — 開いた直後は札が
 * 出ているので、ここで出しても変わらない。
 */
export function pointerMoved(
  previous: ScreenPoint | null,
  next: ScreenPoint
): boolean {
  if (previous === null) return true;
  return previous.screenX !== next.screenX || previous.screenY !== next.screenY;
}

const MODIFIER_KEYS = new Set(["Meta", "Control", "Alt", "Shift", "CapsLock"]);

/** そのキーで札を出すか。修飾キーだけの押し下げ (ショートカットの途中) では出さない。 */
export function wakesCards(key: string): boolean {
  return !MODIFIER_KEYS.has(key);
}

/**
 * 作品ページに札の出し入れを繋ぐ。返り値の `sketchActivity` を、ランナーの `activity` の知らせに繋ぐ。
 */
export function mountSketchCards(
  root: HTMLElement,
  idleMs: number = CARDS_IDLE_MS
): { wake(): void; sketchActivity(): void; dispose(): void } {
  const abort = new AbortController();
  const signal = abort.signal;
  const cards = (): Element[] => [...root.querySelectorAll(CARD_SELECTOR)];
  const inCard = (target: EventTarget | null): boolean =>
    target instanceof Element && target.closest(CARD_SELECTOR) !== null;

  /** 札を押したまま (つまみを掴んでいる)。離すまで消さない。 */
  let pressing = false;
  let lastPointer: ScreenPoint | null = null;
  /**
   * 最後に動いたポインタの種類。乗っている (`:hover`) で消さないのはマウスとペンだけ —
   * タッチ端末はタップした要素に `:hover` を残すので、送るボタンを 1 回押しただけで
   * 札が出たままになる。
   */
  let lastPointerType = "mouse";
  /**
   * ポインタが作品 (実行 iframe) の上にいると分かっている。ランナーの `activity` で立て、
   * 本体の文書の上でポインタが動いたら下ろす。
   *
   * 実行 iframe は `Origin-Agent-Cluster` で本体と別のクラスタにいる (#527)。Chrome では、
   * 本体の要素から iframe へポインタが移っても本体に境界のイベント (`pointerleave` 等) が
   * 届かず、`:hover` が離れた札に残ったままになる。それを信じると、札に乗った後に作品の上へ
   * 移って止めても札が消えない。作品の上にいると分かっている間は `:hover` を見ない。
   */
  let pointerInSketch = false;

  const presence = new CardsPresence({
    idleMs,
    render: (shown) => {
      root.dataset.cards = shown ? "shown" : "hidden";
    },
    isPinned: () =>
      pressing ||
      cards().some(
        (card) =>
          (lastPointerType !== "touch" &&
            !pointerInSketch &&
            card.matches(":hover")) ||
          card.querySelector(":focus-visible") !== null
      ),
  });

  window.addEventListener(
    "pointermove",
    (event) => {
      if (!event.isTrusted) return;
      lastPointerType = event.pointerType;
      pointerInSketch = false;
      // 離したのを取りこぼした (作品の上や窓の外で離した) なら、ここで離したことにする。
      if (pressing && event.buttons === 0) release();
      const point = { screenX: event.screenX, screenY: event.screenY };
      const moved = pointerMoved(lastPointer, point);
      lastPointer = point;
      if (moved) presence.wake();
    },
    { capture: true, passive: true, signal }
  );
  window.addEventListener(
    "pointerdown",
    (event) => {
      lastPointerType = event.pointerType;
      // 本体の文書で押した = ポインタは作品の上にいない (浮かせない pen は move より先に down が来る)。
      if (event.isTrusted) pointerInSketch = false;
      if (inCard(event.target)) pressing = true;
      presence.wake();
    },
    { capture: true, passive: true, signal }
  );
  function release(): void {
    if (!pressing) return;
    pressing = false;
    // 離した時点から数え直す (掴んでいた間に時間が過ぎていても、すぐには消さない)。
    presence.wake();
  }
  window.addEventListener("pointerup", release, { capture: true, signal });
  window.addEventListener("pointercancel", release, { capture: true, signal });
  // 押したまま窓を離れた (別のアプリへ移った) ときも、離したことにする。
  window.addEventListener("blur", release, { signal });
  window.addEventListener(
    "keydown",
    (event) => {
      if (wakesCards(event.key)) presence.wake();
    },
    { capture: true, signal }
  );
  // キーボードで消えた札に入ったら出す。
  root.addEventListener(
    "focusin",
    (event) => {
      if (inCard(event.target)) presence.wake();
    },
    { signal }
  );

  return {
    wake: () => presence.wake(),
    sketchActivity: () => {
      // 押したままの扱い (`pressing`) は変えない。知らせは 2 段の postMessage で遅れて
      // 届きうるし、作品のコードからも送れる。離したことは本体のイベントで決める。
      pointerInSketch = true;
      presence.wake();
    },
    dispose: () => {
      abort.abort();
      presence.dispose();
    },
  };
}
