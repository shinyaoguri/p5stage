/**
 * 大きく見る枠で作品を順に替える操作 (#920 / ADR 0140 決定 7)。
 *
 * 枠の上の帯に置いた「順に替える / 一時停止 / 再開」のボタンと間隔の選択肢を、時間の扱い
 * (`RotationTimer`) に繋ぐ。枠 (`CollectionFocusView`) はタイマーを持たず、ここが `next()` で
 * 進め、枠の `onShow` / `onClose` を受けて数え直す・止める。
 *
 * - 回す並びは枠の前 / 次と同じ (絞り込みのチップで見えているタイルを、格子の順に)
 * - 枠を開いた直後は回さない。見る人が押してから回す (コードを読んでいる間に替わらないように)
 * - K キーでも一時停止 / 再開できる (選択肢の上では打った字を選択肢に渡す)
 * - タブを裏に回している間は数えない
 */

import {
  parseRotationInterval,
  rotationSeconds,
  rotationToggleLabel,
  RotationTimer,
  type RotationState,
} from "../../lib/studios/collection-rotation";
import { pageLocale } from "../ui/page-locale";

/** 枠のうち、順に替えるのに使うところ。 */
export interface RotatableView {
  next(): void;
}

/** 枠から呼ぶ口。 */
export interface CollectionRotation {
  /** 見せる作品が替わった (`onShow`)。`length` は今の並びの長さ、`own` はその作品だけの長さ (秒)。 */
  shown(length: number, own: number | null): void;
  /** 枠を閉じた (`onClose`)。 */
  closed(): void;
}

/**
 * 枠の中のボタン (`[data-focus-rotate]`) と選択肢 (`[data-focus-interval]`) を繋ぐ。
 * どちらかが無ければ何もしない (前 / 次と閉じるだけで働く)。
 */
export function startCollectionRotation(
  dialog: HTMLDialogElement,
  view: RotatableView
): CollectionRotation | null {
  const toggle = dialog.querySelector<HTMLButtonElement>("[data-focus-rotate]");
  // 型引数で絞らず `instanceof` で確かめる。Worker の型 (HTMLRewriter の `Element`) と
  // 重なる型検査の中で、`HTMLSelectElement` を型引数に渡せないため (submit-dialog.ts と同じ)。
  const select = dialog.querySelector("[data-focus-interval]");
  if (toggle === null || !(select instanceof HTMLSelectElement)) return null;
  const seconds = parseRotationInterval(select.value);
  if (seconds === null) return null;
  /** 見る人が選んだ間隔。選ぶまでは、主催が決めた長さ (#1435) に従う。 */
  let chosen: number | null = null;

  const showState = (state: RotationState): void => {
    dialog.dataset.rotation = state;
    toggle.textContent = rotationToggleLabel(state, pageLocale());
  };
  const timer = new RotationTimer({
    intervalMs: seconds * 1000,
    advance: () => view.next(),
    onState: showState,
  });
  showState(timer.state);

  toggle.addEventListener("click", () => timer.toggle());
  select.addEventListener("change", () => {
    const next = parseRotationInterval(select.value);
    if (next === null) return;
    chosen = next;
    timer.setIntervalMs(next * 1000);
  });
  dialog.addEventListener("keydown", (event) => {
    if (event.key !== "k" && event.key !== "K") return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) {
      return;
    }
    if (event.target instanceof HTMLSelectElement) return;
    // 替える先が無いときは回さない (ボタンも押せない)。
    if (toggle.disabled) return;
    event.preventDefault();
    timer.toggle();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) timer.suspend();
    else timer.resume();
  });
  if (document.hidden) timer.suspend();

  return {
    shown(length, own) {
      // 1 本しか見えていなければ替える先が無い。回していたら止める。
      toggle.disabled = length < 2;
      if (length < 2) timer.stop();
      else timer.setIntervalMs(rotationSeconds(chosen, own, seconds) * 1000);
    },
    closed() {
      timer.stop();
    },
  };
}
