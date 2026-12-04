/**
 * エディタの「配信中」の印 (#205 / ADR 0037)。
 *
 * 配信は自動で始まる (#205 の決めたこと 1)。始める・終えるのボタンが無い代わりに、
 * **作者が今配信していることに気付ける**よう操作列に印を置く。押す口は無い
 * (配信に対してできる操作が無い — 止めたければ限定公開にする) ので、下書きの印
 * (`draft-indicator.ts`) と同じくボタンではなくただの印にし、説明はホバー (`title`)
 * と支援技術 (`aria-label`) で読ませる。操作列は文字を置かない (#41 の 6) ので、
 * 印は電波のアイコン 1 つ。
 *
 * 状態は `AuthorPresence` の `onState` から来る。
 */

import "../../styles/broadcast-indicator.css";

import { ICONS } from "../ui/toolbar-button";

import type { AuthorPresenceState } from "./author-presence";

/** 印の見せ方。 */
export interface BroadcastIndicatorView {
  /** 印ごと隠すか。配信しない作品 (未保存・限定公開・凍結) では出さない。 */
  readonly hidden: boolean;
  /** 配信中として目立たせるか。繋がっていないときは薄く出す。 */
  readonly active: boolean;
  /** ホバーと読み上げの文面。隠すときは空。 */
  readonly label: string;
}

/**
 * 作者の接続の状態から、印の見せ方を決める。
 *
 * - `connected` … 配信中。一覧に載ることと、載せたくなければ限定公開にすればよい
 *   ことを言う (#205 の決めたこと 1)
 * - `connecting` … 開いた直後と、回線が切れて繋ぎ直している間。**薄く出す** —
 *   作者からは「配信しているつもり」の作品なので、消すと切れたことに気付けない
 * - `refused` … このタブは断られた。同じ作品を開いているタブが多すぎる (他のタブで
 *   配信は続いている) か、作品がいま配信できない (別のタブで限定公開にした・凍結した)。
 *   どちらかはここからは分からないので、両方を言って薄く出す
 * - `off` … 配信しない作品。出さない
 */
export function broadcastIndicatorView(
  state: AuthorPresenceState
): BroadcastIndicatorView {
  switch (state) {
    case "connected":
      return {
        hidden: false,
        active: true,
        label:
          "配信中 — この作品を開いている間は、一覧に「配信中」として載ります (載せたくなければ作品メニューから限定公開に)",
      };
    case "connecting":
      return {
        hidden: false,
        active: false,
        label:
          "配信に接続しています (公開作品を開いている間は、一覧に「配信中」として載ります)",
      };
    case "refused":
      return {
        hidden: false,
        active: false,
        label:
          "このタブは配信に加わっていません (同じ作品を開いているタブが多すぎるか、作品がいま配信できない状態です)",
      };
    case "off":
      return { hidden: true, active: false, label: "" };
  }
}

export class BroadcastIndicator {
  readonly #element: HTMLElement;

  constructor(host: HTMLElement) {
    this.#element = document.createElement("span");
    this.#element.id = "broadcast-status";
    this.#element.className = "broadcast-indicator";
    // 出入りがあるので `status` で読ませる。配信しない間は要素ごと隠れている。
    this.#element.setAttribute("role", "status");
    this.#element.innerHTML = ICONS.broadcast;
    this.#element.querySelector("svg")?.setAttribute("aria-hidden", "true");
    this.#element.hidden = true;
    host.appendChild(this.#element);
  }

  render(state: AuthorPresenceState): void {
    const view = broadcastIndicatorView(state);
    this.#element.hidden = view.hidden;
    this.#element.classList.toggle("is-live", view.active);
    if (view.hidden) {
      this.#element.removeAttribute("title");
      this.#element.removeAttribute("aria-label");
      return;
    }
    this.#element.title = view.label;
    this.#element.setAttribute("aria-label", view.label);
  }
}
