/**
 * 作品ページのいいね (#201 / ADR 0033 の決定 2)。
 *
 * HTML には件数だけが載る (共有キャッシュに載るので誰に対しても同じ)。ログインしていて
 * 自分の作品でない人にだけ、ここが「自分が押したか」を `no-store` の API で引いて
 * 押せるボタンに差し替える。
 *
 * 押したら**応答を待たずに表示を変え**、失敗したら戻す。件数は応答で数え直した値に
 * 合わせる (他の人が同時に押していれば、見えていた件数より動くことがある)。
 * 押す頻度の上限 (429 — `lib/sketches/like-rate-limit.ts`) もほかの失敗と同じく戻し、
 * サーバの message を知らせに出す。
 */

import { showToast } from "../ui/toast";

interface LikeState {
  readonly liked: boolean;
  readonly count: number;
}

function readState(body: unknown): LikeState | null {
  const source = body as { liked?: unknown; count?: unknown } | null;
  if (
    typeof source?.liked !== "boolean" ||
    typeof source.count !== "number" ||
    !Number.isSafeInteger(source.count)
  ) {
    return null;
  }
  return { liked: source.liked, count: source.count };
}

function endpoint(sketchId: string): string {
  return `/api/sketches/${encodeURIComponent(sketchId)}/like`;
}

export class LikeButton {
  readonly #host: HTMLElement;
  readonly #sketchId: string;
  readonly #frozen: boolean;
  #state: LikeState = { liked: false, count: 0 };
  #button: HTMLButtonElement | null = null;
  #pending = false;

  constructor(host: HTMLElement, sketchId: string, frozen: boolean) {
    this.#host = host;
    this.#sketchId = sketchId;
    this.#frozen = frozen;
  }

  /** 状態を引いてボタンにする。引けなければ件数の表示のまま。 */
  async attach(): Promise<void> {
    let state: LikeState | null = null;
    try {
      const response = await fetch(endpoint(this.#sketchId), {
        headers: { Accept: "application/json" },
      });
      if (response.ok) state = readState(await response.json());
    } catch {
      // 通信できないだけで閲覧を壊さない。押せないだけ。
    }
    if (state === null) return;

    this.#state = state;
    // 凍結した作品には新しく付けられない。付けてある人だけが外せる。
    if (this.#frozen && !state.liked) {
      this.#render();
      return;
    }

    const button = document.createElement("button");
    button.type = "button";
    button.className = "sketch-like";
    button.id = "sketch-like-button";
    button.addEventListener("click", () => void this.#toggle());
    this.#button = button;
    this.#host.replaceChildren(button);
    this.#render();
  }

  #render(): void {
    const { liked, count } = this.#state;
    const target = this.#button ?? this.#host;
    // HTML 側 (`[id].astro`) と同じ形にする。「いいね」の語は狭い画面で読み上げ用に
    // 畳む (#670 — styles/sketch-bar.css) ので、器に分けておく。
    const label = document.createElement("span");
    label.className = "sketch-like-label";
    label.textContent = "いいね";
    target.replaceChildren(`${liked ? "♥" : "♡"} `, label, ` ${count}`);
    if (this.#button !== null) {
      this.#button.setAttribute("aria-pressed", String(liked));
      this.#button.title = liked ? "いいねを外す" : "いいねする";
    }
  }

  async #toggle(): Promise<void> {
    if (this.#pending) return;
    this.#pending = true;

    const before = this.#state;
    const on = !before.liked;
    this.#state = {
      liked: on,
      count: Math.max(0, before.count + (on ? 1 : -1)),
    };
    this.#render();

    const result = await this.#send(on);
    if (typeof result === "string") {
      this.#state = before;
      showToast(result, "error");
    } else {
      this.#state = result;
    }
    this.#pending = false;
    this.#render();
  }

  /** 付ける / 外す。成功なら数え直した状態、失敗なら利用者に見せる文言を返す。 */
  async #send(on: boolean): Promise<LikeState | string> {
    let response: Response;
    try {
      response = await fetch(endpoint(this.#sketchId), {
        method: on ? "PUT" : "DELETE",
        headers: { Accept: "application/json" },
      });
    } catch {
      return "いいねできませんでした。接続を確認してください";
    }
    const body: unknown = await response.json().catch(() => null);
    const state = response.ok ? readState(body) : null;
    if (state !== null) return state;
    const message = (body as { message?: unknown } | null)?.message;
    return typeof message === "string" && message !== ""
      ? message
      : `いいねできませんでした (${response.status})`;
  }
}
