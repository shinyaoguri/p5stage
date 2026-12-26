/**
 * 作品ページからリアクションを送るボタンの列 (#206 / ADR 0039)。
 *
 * 出るのは**作者が受け付けていて、このページから送れるとき**だけ (ログインしていて、
 * 作者本人ではない — 判断はサーバ。`LiveClient` の `onReactions`)。受け付けが切れたら
 * その場で引っ込む。種類は決まった一覧 (`REACTION_KINDS`) だけで、自由入力は無い。
 *
 * 送ったら間隔 (`REACTION_INTERVAL_MS`) のあいだ押せなくする。サーバも同じ間隔で
 * 絞っていて超えた分は黙って捨てるので、押せるのに届かない状態を作らない。
 */

import { sketchMessages } from "../../lib/i18n/sketch";
import { pageLocale } from "../ui/page-locale";
import "../../styles/reactions.css";

import {
  REACTION_INTERVAL_MS,
  REACTION_KINDS,
  type ReactionKind,
} from "../../lib/live/reactions";

const t = sketchMessages(pageLocale());

/**
 * 送った後に押せない長さ (ミリ秒)。サーバの間隔に少し足す — 間隔はサーバに着いた
 * 時刻で数えるので、回線の揺れで次の 1 回が早く着くと捨てられる。
 */
export const REACTION_COOLDOWN_MS = REACTION_INTERVAL_MS + 200;

export interface ReactionPickerOptions {
  /** 送る。送れた (繋がっていた) なら true。 */
  onSend(kind: ReactionKind): boolean;
}

export class ReactionPicker {
  readonly #element: HTMLElement;
  readonly #buttons: HTMLButtonElement[] = [];
  #cooldown: ReturnType<typeof setTimeout> | null = null;

  constructor(host: HTMLElement, options: ReactionPickerOptions) {
    this.#element = document.createElement("div");
    this.#element.className = "reaction-picker";
    this.#element.id = "reaction-picker";
    this.#element.setAttribute("role", "group");
    this.#element.setAttribute("aria-label", t.reactions);
    this.#element.hidden = true;

    for (const kind of REACTION_KINDS) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "reaction-send";
      button.dataset.kind = kind.id;
      button.textContent = kind.emoji;
      button.title = t.sendReaction(t[kind.id]);
      button.setAttribute("aria-label", t.sendReaction(t[kind.id]));
      button.addEventListener("click", () => {
        if (!options.onSend(kind.id)) return;
        this.#coolDown();
      });
      this.#buttons.push(button);
      this.#element.appendChild(button);
    }

    host.appendChild(this.#element);
  }

  /** 送れる間だけ出す。 */
  setOpen(open: boolean): void {
    this.#element.hidden = !open;
  }

  #coolDown(): void {
    for (const button of this.#buttons) button.disabled = true;
    if (this.#cooldown !== null) clearTimeout(this.#cooldown);
    this.#cooldown = setTimeout(() => {
      this.#cooldown = null;
      for (const button of this.#buttons) button.disabled = false;
    }, REACTION_COOLDOWN_MS);
  }
}
