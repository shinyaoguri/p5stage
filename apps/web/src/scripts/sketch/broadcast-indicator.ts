/**
 * エディタの「ライブ」のインジケータ (#205 / ADR 0037)。帯の「共有」の開閉ボタンの
 * 顔に入る (ADR 0110 決定 2 — `share-menu.ts`)。ライブでない間は隠れ、ボタンは控えめな
 * アイコンに戻る。
 *
 * ライブは自動で始まる (#205 の決めたこと 1)。始める・終えるのボタンが無い代わりに、
 * **作者が今ライブ中であることに気付ける**よう操作列にインジケータを置く。ライブそのものに
 * 対してできる操作は無い (止めたければ限定公開にする) ので、インジケータ自体はただの表示に
 * し、説明はホバー (`title`) と支援技術 (`aria-label`) で読ませる。操作列は文字を置かない
 * (#41 の 6) ので、インジケータは電波のアイコン 1 つ。
 *
 * 状態は `AuthorPresence` の `onState` から来る。ライブ中は、今この作品を見ている
 * 閲覧者の数をインジケータの横に小さく添える (`onViewers` — #205 第 4 段)。
 */

import "../../styles/broadcast-indicator.css";

import { viewerCountView } from "../../lib/live/viewers";
import { ICONS } from "../ui/toolbar-button";

import type { AuthorPresenceState } from "./author-presence";

/** インジケータの見せ方。 */
export interface BroadcastIndicatorView {
  /** インジケータごと隠すか。ライブにならない作品 (未保存・限定公開・凍結) では出さない。 */
  readonly hidden: boolean;
  /** ライブ中として目立たせるか。繋がっていないときは薄く出す。 */
  readonly active: boolean;
  /** ホバーと読み上げの文面。隠すときは空。 */
  readonly label: string;
  /** インジケータの横に添える閲覧者の数。添えないなら null (ライブ中でない・0 人)。 */
  readonly viewers: string | null;
}

const LIVE_LABEL =
  "ライブ — 一覧に「ライブ」として載っています (終えるときは「共有」のメニューから)";

/** スタジオの所属者にだけ見せるライブ (#858 / ADR 0131)。一覧には載らない。 */
const STUDIO_LIVE_LABEL =
  "ライブ — スタジオの所属者にだけ見えています (終えるときは「共有」のメニューから)";

/**
 * コレクションの「作業中を見せ合う」で、選ばなくても所属者に見えている回 (#859 / ADR 0131
 * 決定 11)。作者に知られないまま見せないよう、選んだライブと同じ印で出し、止め方を言う。
 */
const STUDIO_SHARE_LABEL =
  "このスタジオの所属者に見えています — 作業中を見せ合うコレクションの設定です (この回だけ止めるときは「共有」のメニューから)";

/**
 * 作者の接続の状態から、インジケータの見せ方を決める。
 *
 * - `connected` … ライブ中。一覧に載っていることと、終える場所 (「共有」のメニュー —
 *   #691 / ADR 0108) を言う
 * - `connecting` … 開いた直後と、回線が切れて繋ぎ直している間。**薄く出す** —
 *   作者からは「ライブのつもり」の作品なので、消すと切れたことに気付けない
 * - `refused` … このタブは断られた。同じ作品を開いているタブが多すぎる (他のタブで
 *   ライブは続いている) か、作品がいまライブにできない (別のタブで限定公開にした・凍結した)。
 *   どちらかはここからは分からないので、両方を言って薄く出す
 * - `off` … ライブを選んでいない・ライブにできない作品。出さない
 *
 * 閲覧者の数 (`viewers`) は**繋がっている間だけ**添える。0 人なら添えない
 * (`viewerCountView`)。数はインジケータの文面にも入れて、ホバーと読み上げで読めるようにする。
 */
export function broadcastIndicatorView(
  state: AuthorPresenceState,
  viewers: number | null = null,
  studio = false,
  auto = false
): BroadcastIndicatorView {
  switch (state) {
    case "connected": {
      const count = viewerCountView(viewers, "author");
      const label =
        studio && auto
          ? STUDIO_SHARE_LABEL
          : studio
            ? STUDIO_LIVE_LABEL
            : LIVE_LABEL;
      return {
        hidden: false,
        active: true,
        label: count === null ? label : `${label}。${count.label}`,
        viewers: count?.text ?? null,
      };
    }
    case "connecting":
      return {
        hidden: false,
        active: false,
        label: "接続しています",
        viewers: null,
      };
    case "refused":
      return {
        hidden: false,
        active: false,
        label:
          "このタブはライブに加わっていません (同じ作品を開いているタブが多すぎるか、作品がいまライブにできない状態です)",
        viewers: null,
      };
    case "off":
      return { hidden: true, active: false, label: "", viewers: null };
  }
}

export class BroadcastIndicator {
  readonly #element: HTMLElement;
  /** 閲覧者の数を添える器 (目のアイコン + 数字)。読み上げはインジケータの文面が受け持つ。 */
  readonly #viewers: HTMLElement;
  readonly #viewersCount: HTMLElement;
  #state: AuthorPresenceState = "off";
  #viewerCount: number | null = null;
  /** スタジオの所属者にだけ見せるライブか (#858)。 */
  #studio = false;
  /** そのうち、コレクションの設定で自動で見せている回か (#859)。 */
  #auto = false;

  constructor(host: HTMLElement) {
    this.#element = document.createElement("span");
    this.#element.id = "broadcast-status";
    this.#element.className = "broadcast-indicator";
    // 出入りがあるので `status` で読ませる。ライブでない間は要素ごと隠れている。
    this.#element.setAttribute("role", "status");
    this.#element.innerHTML = ICONS.broadcast;
    this.#element.querySelector("svg")?.setAttribute("aria-hidden", "true");
    this.#element.hidden = true;

    this.#viewers = document.createElement("span");
    this.#viewers.className = "broadcast-viewers";
    this.#viewers.setAttribute("aria-hidden", "true");
    this.#viewers.innerHTML = ICONS.visibility;
    this.#viewersCount = document.createElement("span");
    this.#viewers.appendChild(this.#viewersCount);
    this.#viewers.hidden = true;
    this.#element.appendChild(this.#viewers);

    host.appendChild(this.#element);
  }

  /**
   * `studio` はスタジオの所属者にだけ見せるライブか (#858)、`auto` はそのうちコレクションの
   * 「作業中を見せ合う」で自動で見せている回か (#859)。
   */
  render(state: AuthorPresenceState, studio = false, auto = false): void {
    this.#state = state;
    this.#studio = studio;
    this.#auto = studio && auto;
    this.#paint();
  }

  /** 閲覧者の数 (`AuthorPresence` の `onViewers`)。null なら添えない。 */
  setViewers(viewers: number | null): void {
    this.#viewerCount = viewers;
    this.#paint();
  }

  #paint(): void {
    const view = broadcastIndicatorView(
      this.#state,
      this.#viewerCount,
      this.#studio,
      this.#auto
    );
    this.#element.hidden = view.hidden;
    // 自動で見せている回か (#859)。E2E と CSS が見分けるための印。
    if (!view.hidden && this.#auto) this.#element.dataset.studioShare = "";
    else delete this.#element.dataset.studioShare;
    this.#element.classList.toggle("is-live", view.active);
    this.#viewers.hidden = view.viewers === null;
    this.#viewersCount.textContent = view.viewers ?? "";
    if (view.viewers === null) delete this.#element.dataset.viewers;
    else this.#element.dataset.viewers = String(this.#viewerCount);
    if (view.hidden) {
      this.#element.removeAttribute("title");
      this.#element.removeAttribute("aria-label");
      return;
    }
    this.#element.title = view.label;
    this.#element.setAttribute("aria-label", view.label);
  }
}
