/**
 * エディタの「リアクションを受け付ける」スイッチ (#206 / ADR 0039)。
 *
 * ライブのインジケータ (`broadcast-indicator.ts`) のすぐ隣に置く。受け付けは
 * **作品ごと・既定はオフ**で、作者がオンにした作品は次に開いたときもオンのまま
 * (D1 に持つ)。押すと Worker が D1 を書き、同期チャネルに知らせて、開いている作品
 * ページの送るボタンが出入りする。
 *
 * 出すのはライブになる作品 (保存済みの公開作品で、凍結していない) を開いている間だけ —
 * ライブのインジケータと同じ条件 (`AuthorPresence` の状態が `off` でない)。ライブに
 * ならない作品では受け付ける相手がいない。
 *
 * 操作列は文字を置かない (#41 の 6) ので、笑顔のアイコン 1 つで、今の状態は
 * `aria-pressed` と色、説明はホバーと読み上げに渡す。
 */

import "../../styles/reactions.css";

import { makeToolbarButton, setToolbarButtonLabel } from "../ui/toolbar-button";

import type { AuthorPresenceState } from "./author-presence";

/** スイッチの見せ方。 */
export interface ReactionsToggleView {
  /** 隠すか。ライブにならない作品 (未保存・限定公開・凍結) では出さない。 */
  readonly hidden: boolean;
  /** 押されている (受け付けている) か。 */
  readonly pressed: boolean;
  /** 押せないか (切り替えの通信の最中)。 */
  readonly disabled: boolean;
  /** ホバーと読み上げの文面。押すと何が起きるかを言う。 */
  readonly label: string;
}

/**
 * 設定とライブの状態から、スイッチの見せ方を決める。
 *
 * 文面は**押すと何が起きるか** (`toolbar-button.ts` の決まり)。受け付けているときは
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

export class ReactionsToggle {
  readonly #button: HTMLButtonElement;
  readonly #options: ReactionsToggleOptions;
  #enabled = false;
  #presence: AuthorPresenceState = "off";
  #busy = false;

  constructor(host: HTMLElement, options: ReactionsToggleOptions) {
    this.#options = options;
    this.#button = makeToolbarButton({
      id: "reactions-toggle",
      icon: "reaction",
      label: reactionsToggleView(false, "off", false).label,
      onClick: () => void this.#toggle(),
    });
    this.#button.classList.add("reactions-toggle");
    host.appendChild(this.#button);
    this.#paint();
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
    this.#button.hidden = view.hidden;
    this.#button.disabled = view.disabled;
    this.#button.setAttribute("aria-pressed", String(view.pressed));
    setToolbarButtonLabel(this.#button, view.label);
  }
}
