/**
 * 分割表示 (#182 / ADR 0032)。エディタを左・スケッチを右に並べる。
 *
 * **DOM は組み替えない。** 配置は `html[data-layout]` と `--split-ratio` の CSS だけで
 * 切り替える (styles/split-view.css)。実行 iframe を付け替えるとランナーが読み直しに
 * なり、実行中のスケッチが最初からやり直しになるため。
 *
 * 状態の正本は設定の `layout` / `splitRatio` で、このクラスはそれを画面に写すのと、
 * 仕切りの操作を受けるだけを持つ。ドラッグの間は CSS 変数だけを書き換えて設定には
 * 書かず、離したときに `onCommitRatio` を 1 回だけ呼ぶ (動かすたびに IndexedDB へ
 * 書かないため)。
 */

import { editorMessages } from "../../lib/i18n/editor";
import { pageLocale } from "../ui/page-locale";
import "../../styles/split-view.css";

import type { EditorSettings } from "../settings/definitions";
import {
  SPLIT_RATIO_DEFAULT,
  SPLIT_RATIO_MAX,
  SPLIT_RATIO_MIN,
  clampSplitRatio,
  ratioAfterKey,
  ratioAtPointer,
} from "./split-ratio";

const t = editorMessages(pageLocale());

export type Layout = EditorSettings["layout"];

export interface SplitViewOptions {
  /** 仕切りの位置が決まった (ドラッグを離した・キーで動かした・ダブルクリック)。 */
  onCommitRatio(ratio: number): void;
}

export class SplitView {
  readonly #root: HTMLElement;
  readonly #divider: HTMLElement;
  readonly #options: SplitViewOptions;
  #layout: Layout = "overlay";
  #ratio = SPLIT_RATIO_DEFAULT;

  /** @param root 編集画面の器 (`#editor-root`)。比率はこの横幅を基準に測る。 */
  constructor(root: HTMLElement, options: SplitViewOptions) {
    this.#root = root;
    this.#options = options;

    this.#divider = document.createElement("div");
    this.#divider.id = "split-divider";
    this.#divider.setAttribute("role", "separator");
    this.#divider.setAttribute("aria-orientation", "vertical");
    this.#divider.setAttribute("aria-label", t.divider);
    this.#divider.setAttribute("aria-valuemin", percent(SPLIT_RATIO_MIN));
    this.#divider.setAttribute("aria-valuemax", percent(SPLIT_RATIO_MAX));
    this.#divider.tabIndex = 0;
    this.#divider.title = t.dividerNote;
    root.appendChild(this.#divider);

    this.#bindPointer();
    this.#divider.addEventListener("keydown", (event) => {
      const next = ratioAfterKey(this.#ratio, event.key);
      if (next === null) return;
      event.preventDefault();
      this.#commit(next);
    });
    this.#divider.addEventListener("dblclick", () =>
      this.#commit(SPLIT_RATIO_DEFAULT)
    );
  }

  get layout(): Layout {
    return this.#layout;
  }

  get split(): boolean {
    return this.#layout === "split";
  }

  /** 設定を画面に写す。比率の CSS 変数は css-variables.ts が書く。 */
  apply(settings: EditorSettings): void {
    this.#layout = settings.layout;
    this.#ratio = clampSplitRatio(settings.splitRatio);
    document.documentElement.dataset.layout = settings.layout;
    this.#syncAria();
  }

  #syncAria(): void {
    this.#divider.setAttribute("aria-valuenow", percent(this.#ratio));
  }

  /** ドラッグ中の見た目だけを変える (設定には書かない)。 */
  #preview(ratio: number): void {
    this.#ratio = clampSplitRatio(ratio);
    document.documentElement.style.setProperty(
      "--split-ratio",
      String(this.#ratio)
    );
    this.#syncAria();
  }

  #commit(ratio: number): void {
    this.#preview(ratio);
    this.#options.onCommitRatio(this.#ratio);
  }

  #bindPointer(): void {
    const html = document.documentElement;
    let dragging = false;
    const ratioAt = (clientX: number) =>
      ratioAtPointer(clientX, this.#root.getBoundingClientRect());

    this.#divider.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      dragging = true;
      this.#divider.setPointerCapture(event.pointerId);
      // iframe の上を跨ぐとイベントを iframe に取られる。ドラッグの間だけ
      // 実行領域の pointer-events を切る (split-view.css の `.split-dragging`)。
      html.classList.add("split-dragging");
    });

    this.#divider.addEventListener("pointermove", (event) => {
      if (!dragging) return;
      this.#preview(ratioAt(event.clientX));
    });

    const end = (event: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      html.classList.remove("split-dragging");
      if (this.#divider.hasPointerCapture(event.pointerId)) {
        this.#divider.releasePointerCapture(event.pointerId);
      }
      this.#commit(this.#ratio);
    };
    this.#divider.addEventListener("pointerup", end);
    this.#divider.addEventListener("pointercancel", end);
  }
}

/** aria-value* は百分率の整数で出す (読み上げが「50」になる)。 */
function percent(ratio: number): string {
  return String(Math.round(ratio * 100));
}
