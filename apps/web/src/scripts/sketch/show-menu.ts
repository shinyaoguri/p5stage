/**
 * エディタの帯の槽 5「見せる」(ADR 0099 決定 3)。
 *
 * 別の窓で作品ページを並べること (投影・ライブの確認) と、ライブ (#205 / ADR 0037) を
 * 1 つの口にまとめる。保存済みの作品なら公開範囲を問わず出す — 限定公開でも、URL を
 * 知っている人に見せる・自分で並べる道は要る。
 *
 * - **顔**: ライブにかかわる状態 (ライブ中・接続中・断られた) の間はライブの印
 *   (`broadcast-indicator.ts` — 印と人数) を、それ以外は控えめなアイコンを出す
 * - **メニュー**: 今の状態の 1 行 / 見ている人の画面を開く (作品ページを別のタブ・窓で) /
 *   URL をコピー / リアクションの受け付け (ライブにできる作品だけ — `reactions-toggle.ts`
 *   が項目を出し入れする)
 *
 * 状態の 1 行は開閉ボタンの説明 (`aria-describedby`) にもなる。名前は押すと何が起きるか
 * だけを言う (toolbar-button.ts の決まり)。
 */

import "../../styles/show-menu.css";

import { viewerCountView } from "../../lib/live/viewers";
import { sketchPermalink } from "../../lib/sketches/content";
import type { Visibility } from "../../lib/sketches/sketch";
import { DropdownMenu, makeMenuItem, makeMenuLink } from "../ui/menu";
import { makeToolbarButton } from "../ui/toolbar-button";

import type { AuthorPresenceState } from "./author-presence";

/** 「見せる」が知る作品の状態。 */
export interface ShowState {
  /** 器 (作品) の id。null なら保存前で、「見せる」ごと出さない。 */
  readonly sketchId: string | null;
  /** 作者の接続の状態 (`AuthorPresence` の `onState`)。 */
  readonly presence: AuthorPresenceState;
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
 * ライブ中なら何人が見ているか、ライブでなければ**なぜならないか**を言う
 * (ライブは勝手に始まるので、ならない理由は作者が探しにくい)。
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
    return "Gist が消えて凍結した作品なので、ライブになりません";
  }
  if (state.visibility === "unlisted") {
    return "限定公開なのでライブになりません (URL を知っている人だけが見られます)";
  }
  if (!state.saved) {
    return "まだ Gist に保存していないので、ライブになりません";
  }
  return "ライブになっていません";
}

const OPEN_LABEL = "見せる (作品ページを開く・URL をコピー)";
const CLOSE_LABEL = "見せるメニューを閉じる";

export interface ShowMenuOptions {
  /** コピーできた・できなかったを知らせる (トースト)。 */
  onCopied(url: string): void;
  onCopyFailed(url: string): void;
}

export class ShowMenu {
  readonly #host: HTMLElement;
  readonly #toggle: HTMLButtonElement;
  readonly #menu: DropdownMenu;
  readonly #status: HTMLElement;
  readonly #pageLink: HTMLAnchorElement;
  readonly #options: ShowMenuOptions;
  #state: ShowState = {
    sketchId: null,
    presence: "off",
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
    // 顔: ライブにかかわる間はライブの印、それ以外は控えめなアイコン (CSS が切り替える)。
    this.#host.dataset.presence = this.#state.presence;
  }
}
