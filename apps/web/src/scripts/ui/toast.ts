/**
 * 一過性の知らせ (#41 の 5)。
 *
 * 移植元は canvastage の `showToast()` (`src/toast.ts`)。画面右上に短く出して
 * 自分で消える通知で、**出来事の報告だけ**を載せる。
 *
 * 載せるものと載せないものの線引きは「消えても状態が分からなくならないか」。
 *
 * - 載せる … `下書きを復元しました` / `作品ページの URL をコピーしました` / 各種の失敗のように、
 *   **もう終わった出来事**の報告。読み逃しても画面の意味は変わらない
 * - 載せない … `未保存の変更があります` / `下書きを保存できません` のように、
 *   **今そうである状態**。消えると気付けないまま書き続けることになるので、
 *   常時見えている場所に残す (行き先は #41 の 6)
 *
 * canvastage から変えた点は 3 つ。理由はそれぞれの箇所に書く。
 */

import "../../styles/toast.css";
import { prefersReducedMotion } from "./reduced-motion";

export type ToastType = "info" | "success" | "error";

/** 同時に出す上限。溢れたら古い方から閉じる。 */
const MAX_VISIBLE = 3;

/**
 * 出したままにする時間。
 *
 * 失敗だけ長い。失敗の文言は「次に何をすればいいか」まで含む
 * (`ログインが切れました。ログインし直してください` など) ので、読み切る時間が要る。
 */
const DURATION_MS: Record<ToastType, number> = {
  info: 4000,
  success: 4000,
  error: 8000,
};

/**
 * 操作を添えた知らせを出したままにする時間。
 *
 * 読んでから押すかどうかを決める間が要る。それでも消える — 押さなくても困らない
 * 誘いだけを載せる (押さないと困るものは、消えない場所に置く)。
 */
const ACTION_DURATION_MS = 12000;

/** 消える動きの長さ。CSS の `toast-exit` と合わせる。動きを減らす設定では待たない。 */
const EXIT_MS = 300;

/**
 * 知らせに添える操作 (#289)。
 *
 * 「今できること」への導線で、押すと通知は閉じる。**押さなくても済む誘いだけ**に使う
 * (未指定のライセンスを選ぶ促しなど)。知らせは消えるので、そこにしか無い操作を置かない。
 */
export interface ToastAction {
  readonly label: string;
  /** 押したときの id (E2E が掴む)。 */
  readonly id?: string;
  onClick(): void;
}

interface LiveToast {
  readonly element: HTMLElement;
  readonly message: string;
  readonly type: ToastType;
  timer: ReturnType<typeof setTimeout> | null;
  /** 出したままにする時間。 */
  readonly duration: number;
  /**
   * 操作にポインタが乗っている・フォーカスがある。その間は時間で消さない
   * (押そうとしている・読み上げで辿っている最中に消えると、押す先が無くなる)。
   */
  hovered: boolean;
  focused: boolean;
}

let container: HTMLElement | null = null;

/** 出ている知らせ。古い順に並ぶ (溢れたときに閉じる順序でもある)。 */
const live: LiveToast[] = [];

function toastContainer(): HTMLElement {
  if (container !== null && container.isConnected) return container;

  const element = document.createElement("div");
  element.id = "toast-container";
  /*
   * 支援技術へは `polite` で読ませる。
   *
   * 失敗も含めて割り込ませない。ここに出るのは**もう終わった出来事**で、今の操作を
   * 止めてまで読ませるものではない。操作を止める失敗 (派生の失敗など) は
   * ダイアログの中の `role="alert"` が別に持っている。
   */
  element.setAttribute("role", "status");
  element.setAttribute("aria-live", "polite");
  document.body.appendChild(element);

  container = element;
  return element;
}

/**
 * 知らせを出す。
 *
 * 同じ文言が既に出ているときは積まずに時間を延ばす。連続で同じ失敗を踏むのは
 * 普通の操作 (使えないファイル名を続けて入れるなど) で、そのたびに積むと画面が
 * 同じ文字で埋まる。
 */
export function showToast(
  message: string,
  type: ToastType,
  action?: ToastAction
): void {
  const shown = live.find(
    (toast) => toast.message === message && toast.type === type
  );
  if (shown !== undefined) {
    schedule(shown);
    return;
  }

  const element = document.createElement("div");
  element.className = `toast toast-${type}`;
  // 種別は見た目だけでなく機械にも読めるようにする (E2E が色ではなくここを見る)。
  element.dataset.type = type;
  element.textContent = message;
  toastContainer().appendChild(element);

  const toast: LiveToast = {
    element,
    message,
    type,
    timer: null,
    duration: action === undefined ? DURATION_MS[type] : ACTION_DURATION_MS,
    hovered: false,
    focused: false,
  };
  if (action !== undefined) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "toast-action";
    if (action.id !== undefined) button.id = action.id;
    button.textContent = action.label;
    button.addEventListener("click", () => {
      dismiss(toast);
      action.onClick();
    });
    // 操作に触れている間は時間を止め、離れたら測り直す。
    const hold = (key: "hovered" | "focused", held: boolean) => {
      toast[key] = held;
      if (isHeld(toast)) pause(toast);
      else schedule(toast);
    };
    button.addEventListener("mouseenter", () => hold("hovered", true));
    button.addEventListener("mouseleave", () => hold("hovered", false));
    button.addEventListener("focusin", () => hold("focused", true));
    button.addEventListener("focusout", () => hold("focused", false));
    element.classList.add("has-action");
    element.appendChild(button);
  }
  live.push(toast);
  schedule(toast);

  // 溢れた分は古い方から閉じる。閉じている最中のものは `live` から外れているので、
  // 消える動きが終わるのを待たずに数え直せる。触れている操作の知らせは飛ばす。
  while (live.length > MAX_VISIBLE) {
    const oldest = live.find((toast) => !isHeld(toast));
    if (oldest === undefined) break;
    dismiss(oldest);
  }
}

function isHeld(toast: LiveToast): boolean {
  return toast.hovered || toast.focused;
}

function pause(toast: LiveToast): void {
  if (toast.timer !== null) clearTimeout(toast.timer);
  toast.timer = null;
}

/** 時間を測り直す。操作に触れている間は止めたまま (離れたときに測り直す)。 */
function schedule(toast: LiveToast): void {
  pause(toast);
  if (isHeld(toast)) return;
  toast.timer = setTimeout(() => dismiss(toast), toast.duration);
}

function dismiss(toast: LiveToast): void {
  const index = live.indexOf(toast);
  // 時間切れと溢れの両方から来ることがある。二度目は何もしない。
  if (index === -1) return;
  live.splice(index, 1);

  if (toast.timer !== null) clearTimeout(toast.timer);
  // 動きを減らす設定では消える動きが無い (toast.css)。動きのための待ちを残さず、すぐ外す。
  if (prefersReducedMotion()) {
    toast.element.remove();
    return;
  }
  toast.element.classList.add("toast-exit");
  setTimeout(() => toast.element.remove(), EXIT_MS);
}
