/**
 * エディタの「リアクションを受け付ける」スイッチ (#206 / ADR 0039)。
 *
 * 帯の槽 5「見せる」のメニューの末尾に置く (ADR 0099 決定 3 — `show-menu.ts`)。受け付けは
 * **作品ごと・既定はオフ**で、作者がオンにした作品は次に開いたときもオンのまま
 * (D1 に持つ)。押すと Worker が D1 を書き、同期チャネルに知らせて、開いている作品
 * ページの送るボタンが出入りする。
 *
 * 出すのはライブになる作品 (保存済みの公開作品で、凍結していない) を開いている間だけ —
 * ライブのインジケータと同じ条件 (`AuthorPresence` の状態が `off` でない)。ライブに
 * ならない作品では受け付ける相手がいない。
 *
 * メニューの項目なので名前は文字で「リアクションを受け付ける」のまま動かさず、今の状態は
 * `aria-pressed` と色・「オン」の札、押すと何が起きるかの説明はホバー (`title`) に渡す。
 * 押してもメニューは閉じない (切り替わった状態をその場で見せる)。
 */

import "../../styles/reactions.css";

import { makeMenuItem } from "../ui/menu";

import type { AuthorPresenceState } from "./author-presence";

/** スイッチの見せ方。 */
export interface ReactionsToggleView {
  /** 隠すか。ライブにならない作品 (未保存・限定公開・凍結) では出さない。 */
  readonly hidden: boolean;
  /** 押されている (受け付けている) か。 */
  readonly pressed: boolean;
  /** 押せないか (切り替えの通信の最中)。 */
  readonly disabled: boolean;
  /** ホバーの文面。押すと何が起きるかを言う。 */
  readonly label: string;
}

/**
 * 設定とライブの状態から、スイッチの見せ方を決める。
 *
 * 文面は**押すと何が起きるか**。受け付けているときは
 * 「止める」、いないときは「受け付ける」と、誰の名前が出るかを言う。
 */
export function reactionsToggleView(
  enabled: boolean,
  presence: AuthorPresenceState,
  busy: boolean
): ReactionsToggleView {
  return {
    hidden: presence === "off",
    pressed: enabled,
    disabled: busy,
    label: enabled
      ? "リアクションの受け付けを止める (いまはライブを見ている人が絵文字を送れます)"
      : "リアクションを受け付ける (ログインしてライブを見ている人が、名前付きで絵文字を送れるようになります)",
  };
}

/** 受け付けの切り替えを送る。成功なら null、失敗なら理由。 */
export async function saveLiveReactions(
  sketchId: string,
  enabled: boolean
): Promise<string | null> {
  let response: Response;
  try {
    response = await fetch(
      `/api/sketches/${encodeURIComponent(sketchId)}/live/reactions`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      }
    );
  } catch {
    return "リアクションの受け付けを切り替えられませんでした (接続を確認してください)";
  }
  if (response.ok) return null;
  const body = (await response.json().catch(() => ({}))) as {
    message?: unknown;
  };
  return typeof body.message === "string"
    ? body.message
    : "リアクションの受け付けを切り替えられませんでした";
}

export interface ReactionsToggleOptions {
  /** 開いている作品。無ければ押しても何もしない。 */
  getSketchId(): string | null;
  /** 失敗を知らせる (トースト)。 */
  onError(message: string): void;
}

/** 項目の名前。状態は `aria-pressed` が持つので、名前は動かさない。 */
export const REACTIONS_TOGGLE_NAME = "リアクションを受け付ける";

export class ReactionsToggle {
  readonly #item: HTMLButtonElement;
  readonly #options: ReactionsToggleOptions;
  #enabled = false;
  #presence: AuthorPresenceState = "off";
  #busy = false;

  constructor(options: ReactionsToggleOptions) {
    this.#options = options;
    this.#item = makeMenuItem({
      id: "reactions-toggle",
      icon: "reaction",
      label: REACTIONS_TOGGLE_NAME,
    });
    this.#item.classList.add("reactions-toggle");
    const state = document.createElement("span");
    state.className = "reactions-toggle-state";
    state.setAttribute("aria-hidden", "true");
    state.textContent = "オン";
    this.#item.appendChild(state);
    // メニューは項目を押すと閉じる (menu.ts)。切り替えは状態をその場で見せたいので、
    // ここで止めてメニューに届かせない。
    this.#item.addEventListener("click", (event) => {
      event.stopPropagation();
      void this.#toggle();
    });
    this.#paint();
  }

  /** 「見せる」のメニューへ差す項目。 */
  get item(): HTMLButtonElement {
    return this.#item;
  }

  /** 開いた作品の設定 (作品を開く応答から) か、チャネルから届いた今の設定。 */
  setEnabled(enabled: boolean): void {
    // 通信の最中に届いた値は、切り替える前の値かもしれない。着地した値を優先する。
    if (this.#busy) return;
    this.#enabled = enabled;
    this.#paint();
  }

  /** ライブの状態 (`AuthorPresence` の `onState`)。 */
  setPresence(state: AuthorPresenceState): void {
    this.#presence = state;
    this.#paint();
  }

  async #toggle(): Promise<void> {
    const sketchId = this.#options.getSketchId();
    if (sketchId === null || this.#busy) return;
    const next = !this.#enabled;
    this.#busy = true;
    this.#paint();
    const failure = await saveLiveReactions(sketchId, next);
    this.#busy = false;
    if (failure === null) this.#enabled = next;
    else this.#options.onError(failure);
    this.#paint();
  }

  #paint(): void {
    const view = reactionsToggleView(this.#enabled, this.#presence, this.#busy);
    this.#item.hidden = view.hidden;
    // `disabled` にはしない。押した項目はフォーカスを持っていて、無効にするとフォーカスが
    // 外れ、メニューがフォーカス外れで閉じる (menu.ts)。押せないことは `aria-disabled` で
    // 伝え、最中の押し直しは `#toggle` が断る。
    this.#item.setAttribute("aria-disabled", String(view.disabled));
    this.#item.setAttribute("aria-pressed", String(view.pressed));
    this.#item.title = view.label;
  }
}
