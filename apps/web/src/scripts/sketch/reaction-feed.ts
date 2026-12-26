/**
 * 届いたリアクションを画面の端に出して消す (#206 / ADR 0039)。
 *
 * 作者のエディタと作品ページの両方で使う。**コードを書く邪魔をしない**のが第一で、
 * 端にふわっと出て数秒で消え、押せる領域を持たない (`pointer-events: none`)。音も
 * 点滅も無い。実行 iframe の中には入れない — iframe は別オリジン (要件 5.1) で、
 * 他者のコードが動く場所に本体の表示を置かない。
 *
 * 読み上げには割り込ませない。器は `role="log"` で辿れるが、`aria-live="off"` にして
 * 届くたびに読ませない (作者が書いている最中に読み上げが割り込むと書けない)。
 */

import { sketchMessages } from "../../lib/i18n/sketch";
import "../../styles/reactions.css";

import { pageLocale } from "../ui/page-locale";
import type { ReactionNotice } from "../../lib/live/message";
import { reactionKindView, safeAvatarUrl } from "../../lib/live/reactions";

const t = sketchMessages(pageLocale());

/** 1 つのリアクションの見せ方。 */
export interface ReactionBubbleView {
  readonly emoji: string;
  /** 送り主の名前 (`@login`)。 */
  readonly name: string;
  /** 送り主のアイコン。出せなければ null (名前だけ)。 */
  readonly avatarUrl: string | null;
  /** ホバーと支援技術向けの文面。 */
  readonly label: string;
}

/** 届いたリアクションから見せ方を決める。 */
export function reactionBubbleView(
  reaction: Pick<ReactionNotice, "kind" | "from">
): ReactionBubbleView {
  const kind = reactionKindView(reaction.kind, pageLocale());
  const name = `@${reaction.from.login}`;
  return {
    emoji: kind.emoji,
    name,
    avatarUrl: safeAvatarUrl(reaction.from.avatarUrl),
    label: t.reactionFrom(reaction.from.login, kind.emoji, kind.label),
  };
}

/** 同時に出しておく数。溢れたら古いものから消す (端を埋め尽くさない)。 */
export const MAX_BUBBLES = 6;

/** 出しておく長さ (ミリ秒)。CSS のアニメーションと揃える。 */
export const BUBBLE_LIFETIME_MS = 4000;

export class ReactionFeed {
  readonly #element: HTMLElement;
  #received = 0;

  constructor(host: HTMLElement) {
    this.#element = document.createElement("div");
    this.#element.className = "reaction-feed";
    this.#element.id = "reaction-feed";
    this.#element.setAttribute("role", "log");
    this.#element.setAttribute("aria-live", "off");
    this.#element.setAttribute("aria-label", t.reactionsReceived);
    host.appendChild(this.#element);
  }

  /** 1 つ出す。数秒で消える。 */
  show(reaction: Pick<ReactionNotice, "kind" | "from">): void {
    const view = reactionBubbleView(reaction);

    const bubble = document.createElement("div");
    bubble.className = "reaction-bubble";
    bubble.dataset.kind = reaction.kind;
    bubble.dataset.from = reaction.from.login;
    // 絵文字と名前をまとめて 1 つの文面として読ませる (中身は読み上げから外す)。
    bubble.setAttribute("role", "img");
    bubble.setAttribute("aria-label", view.label);

    const emoji = document.createElement("span");
    emoji.className = "reaction-bubble-emoji";
    emoji.setAttribute("aria-hidden", "true");
    emoji.textContent = view.emoji;
    bubble.appendChild(emoji);

    const sender = document.createElement("span");
    sender.className = "reaction-bubble-from";
    sender.setAttribute("aria-hidden", "true");
    if (view.avatarUrl !== null) {
      const avatar = document.createElement("img");
      avatar.className = "reaction-bubble-avatar";
      avatar.src = view.avatarUrl;
      avatar.alt = "";
      avatar.width = 16;
      avatar.height = 16;
      sender.appendChild(avatar);
    }
    const name = document.createElement("span");
    // `textContent` なので名前は解釈されない。
    name.textContent = view.name;
    sender.appendChild(name);
    bubble.appendChild(sender);

    this.#element.appendChild(bubble);
    while (this.#element.childElementCount > MAX_BUBBLES) {
      this.#element.firstElementChild?.remove();
    }

    // 消すのはアニメーションの終わり。動きを減らす設定などで終わりが来なくても
    // 残らないよう、時間でも消す。
    const remove = () => bubble.remove();
    bubble.addEventListener("animationend", remove, { once: true });
    setTimeout(remove, BUBBLE_LIFETIME_MS + 500);

    // 届いた数 (E2E が頻度の制限を数えるのに見る。画面には出さない)。
    this.#received += 1;
    this.#element.dataset.received = String(this.#received);
  }
}
