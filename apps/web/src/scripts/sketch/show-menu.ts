/**
 * エディタの帯の槽 5「見せる」(ADR 0099 決定 3)。
 *
 * 別の窓で作品ページを並べること (投影・ライブの確認) と、ライブ (#205 / ADR 0037) を
 * 1 つの口にまとめる。保存済みの作品なら公開範囲を問わず出す — 限定公開でも、URL を
 * 知っている人に見せる・自分で並べる道は要る。
 *
 * - **顔**: ライブにかかわる状態 (ライブ中・接続中・断られた) の間はライブの印
 *   (`broadcast-indicator.ts` — 印と人数) を、それ以外は控えめなアイコンを出す
 * - **メニュー**: 今の状態の 1 行 / ライブを始める・終える (#691 / ADR 0108 — ライブは
 *   作者が選ぶ。限定公開・凍結の作品では押せない) / 見ている人の画面を開く (作品ページを
 *   別のタブ・窓で) / URL をコピー / リアクションの受け付け (ライブ中だけ —
 *   `reactions-toggle.ts` が項目を出し入れする)
 *
 * 状態の 1 行は開閉ボタンの説明 (`aria-describedby`) にもなる。名前は押すと何が起きるか
 * だけを言う (toolbar-button.ts の決まり)。
 */

import "../../styles/show-menu.css";

import { EDIT_SEAL_IDLE_MINUTES } from "../../lib/live/presence";
import { viewerCountView } from "../../lib/live/viewers";
import { sketchPermalink } from "../../lib/sketches/content";
import type { Visibility } from "../../lib/sketches/sketch";
import {
  DropdownMenu,
  makeMenuItem,
  makeMenuLink,
  setMenuItemLabel,
} from "../ui/menu";
import { makeToolbarButton } from "../ui/toolbar-button";

import { canStartLive, type AuthorPresenceState } from "./author-presence";

/** 「見せる」が知る作品の状態。 */
export interface ShowState {
  /** 器 (作品) の id。null なら保存前で、「見せる」ごと出さない。 */
  readonly sketchId: string | null;
  /**
   * ライブの状態 (`liveView` — 作者の接続の状態とライブの選択から決めたもの)。
   * ライブを選んでいなければ "off"。
   */
  readonly presence: AuthorPresenceState;
  /** 作者が「ライブを始める」を選んでいるか (#691)。 */
  readonly live: boolean;
  /** 今この作品を見ている数 (`onViewers`)。 */
  readonly viewers: number | null;
  readonly visibility: Visibility;
  /** Gist が消えて凍結した作品か (ADR 0026)。 */
  readonly frozen: boolean;
  /** 中身が Gist に載っているか。載るまではライブにならない。 */
  readonly saved: boolean;
}

/**
 * メニューの先頭に出す今の状態の 1 行。
 *
 * ライブ中なら何人が見ているか、ライブでなければ始めると何が起きるか、始められなければ
 * **なぜ始められないか**を言う。
 */
export function showStatusLine(state: ShowState): string {
  switch (state.presence) {
    case "connected": {
      const count = viewerCountView(state.viewers, "author");
      return count === null
        ? "ライブ中 — 一覧に「ライブ」として載っています。まだ誰も見ていません"
        : `ライブ中 — ${count.label}`;
    }
    case "connecting":
      return "ライブに接続しています";
    case "refused":
      return "このタブはライブに加わっていません (同じ作品を開いているタブが多すぎるか、作品がいまライブにできない状態です)";
    case "off":
      break;
  }
  if (state.frozen) {
    return "Gist が消えて凍結した作品なので、ライブにできません";
  }
  if (state.visibility === "unlisted") {
    return "限定公開なのでライブにできません (URL を知っている人だけが見られます)";
  }
  if (!state.saved) {
    return "まだ Gist に保存していないので、ライブにできません";
  }
  // ライブでない間の保存は、編集の回の区切りまで作者以外に見えない (#679 / ADR 0108)。
  // 保存した途端に見えると思わせないよう、いつ見えるかと、ライブとの違いを言う。
  return `ライブしていません — 保存した版は、エディタを閉じるか ${EDIT_SEAL_IDLE_MINUTES} 分保存しないと作品ページに出ます。始めると保存のたびに見ている人へ届き、一覧に「ライブ」として載ります`;
}

/** ライブを始める・終える項目の見え方 (#691)。 */
export interface LiveItemView {
  readonly label: string;
  /** 押せないか (限定公開・凍結・未保存で、ライブを選んでもいないとき)。 */
  readonly disabled: boolean;
}

/**
 * ライブを始める・終える項目の見え方。**選んでいる間は「終える」を必ず押せる** —
 * 選んだ後に限定公開へ変えた場合なども、選択を取り消す道を残す。
 */
export function liveItemView(state: ShowState): LiveItemView {
  if (state.live) return { label: "ライブを終える", disabled: false };
  return {
    label: "ライブを始める",
    disabled: !canStartLive(state),
  };
}

const OPEN_LABEL = "見せる (作品ページを開く・URL をコピー)";
const CLOSE_LABEL = "見せるメニューを閉じる";

export interface ShowMenuOptions {
  /** 作者がライブを始める (true)・終える (false) を選んだ (#691)。 */
  onLiveChange(live: boolean): void;
  /** コピーできた・できなかったを知らせる (トースト)。 */
  onCopied(url: string): void;
  onCopyFailed(url: string): void;
}

export class ShowMenu {
  readonly #host: HTMLElement;
  readonly #toggle: HTMLButtonElement;
  readonly #menu: DropdownMenu;
  readonly #status: HTMLElement;
  readonly #liveItem: HTMLButtonElement;
  readonly #pageLink: HTMLAnchorElement;
  readonly #options: ShowMenuOptions;
  #state: ShowState = {
    sketchId: null,
    presence: "off",
    live: false,
    viewers: null,
    visibility: "unlisted",
    frozen: false,
    saved: false,
  };

  constructor(host: HTMLElement, options: ShowMenuOptions) {
    this.#host = host;
    this.#options = options;
    this.#host.classList.add("show-menu");

    this.#toggle = makeToolbarButton({
      id: "show-toggle",
      icon: "show",
      label: OPEN_LABEL,
    });
    this.#toggle.classList.add("show-toggle");
    this.#menu = new DropdownMenu(this.#host, this.#toggle, {
      id: "show-menu",
      label: "見せる",
      labelFor: (open) => (open ? CLOSE_LABEL : OPEN_LABEL),
    });

    this.#status = document.createElement("p");
    this.#status.className = "menu-note show-status";
    this.#status.id = "show-status";
    this.#toggle.setAttribute("aria-describedby", this.#status.id);
    this.#menu.body.appendChild(this.#status);

    // ライブを始める・終える (#691 / ADR 0108)。押すとメニューは閉じる (menu.ts) — 結果は
    // 顔の印 (ライブの印と人数) に出る。
    this.#liveItem = makeMenuItem({
      id: "show-live",
      icon: "broadcast",
      label: "ライブを始める",
      onClick: () => {
        const view = liveItemView(this.#state);
        if (view.disabled) return;
        this.#options.onLiveChange(!this.#state.live);
      },
    });
    this.#menu.body.appendChild(this.#liveItem);

    // 見ている人と同じ画面。ライブ中なら別の窓のこちらも追従する。投影するときは
    // この窓をプロジェクタ側へ移す。login を含まない恒久リンク (ADR 0011)。
    this.#pageLink = makeMenuLink({
      id: "show-open-page",
      icon: "externalLink",
      label: "見ている人の画面を開く",
    });
    this.#menu.body.appendChild(this.#pageLink);

    this.#menu.body.appendChild(
      makeMenuItem({
        id: "show-copy-url",
        icon: "link",
        label: "URL をコピー",
        onClick: () => void this.#copy(),
      })
    );

    this.#paint();
  }

  /** 顔に添える印 (ライブの印) の置き場。開閉ボタンそのもの。 */
  get face(): HTMLButtonElement {
    return this.#toggle;
  }

  /** メニューの末尾に項目を足す (リアクションの受け付け)。 */
  addItem(item: HTMLElement): void {
    this.#menu.body.appendChild(item);
  }

  /** 状態の一部を差し替えて描き直す。 */
  update(next: Partial<ShowState>): void {
    this.#state = { ...this.#state, ...next };
    this.#paint();
  }

  #url(): string | null {
    const id = this.#state.sketchId;
    return id === null
      ? null
      : new URL(sketchPermalink(id), window.location.origin).href;
  }

  async #copy(): Promise<void> {
    const url = this.#url();
    if (url === null) return;
    try {
      await navigator.clipboard.writeText(url);
      this.#options.onCopied(url);
    } catch {
      this.#options.onCopyFailed(url);
    }
  }

  #paint(): void {
    const id = this.#state.sketchId;
    this.#host.hidden = id === null;
    if (id === null) {
      this.#menu.close();
      this.#pageLink.removeAttribute("href");
    } else {
      this.#pageLink.href = sketchPermalink(id);
    }
    this.#status.textContent = showStatusLine(this.#state);
    const live = liveItemView(this.#state);
    setMenuItemLabel(this.#liveItem, live.label);
    // `disabled` にはしない (`reactions-toggle.ts` と同じ — フォーカスが外れてメニューが
    // 閉じる)。押せないことは `aria-disabled` で伝え、押されたら `onClick` が断る。
    this.#liveItem.setAttribute("aria-disabled", String(live.disabled));
    // 顔: ライブにかかわる間はライブの印、それ以外は控えめなアイコン (CSS が切り替える)。
    this.#host.dataset.presence = this.#state.presence;
  }
}
