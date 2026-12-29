/**
 * ヘッダーのベルと、そこから開くお知らせの一覧 (#1561 / ADR 1561)。
 *
 * 一覧を開いたら見たことにする。開いている間は未読の線を残し、次に開いたときに消す。
 * ページを移るたびに引かないよう、引いた結果はタブに少しの間だけ置く。
 */

import "../../styles/notices.css";
import { noticeMessages } from "../../lib/i18n/notices";
import type { Notice, NoticeKind } from "../../lib/notices/notice";
import { timeLeft, timeSince } from "../../lib/notices/when";
import { ICONS, type IconName } from "../../lib/ui/icons";
import { DropdownMenu } from "../ui/menu";
import { pageLocale, pagePath } from "../ui/page-locale";

const CACHE_KEY = "p5stage:notices";
/** ページを移っても引き直さない間。 */
const FRESH_MS = 60_000;
/** 開いたままのページで引き直す間隔。 */
const POLL_MS = 5 * 60_000;

interface Loaded {
  readonly login: string;
  /** サーバの時刻。見たことにするときに送り返す。 */
  readonly at: number;
  /** 引いた時刻 (この端末の時計)。 */
  readonly loadedAt: number;
  readonly notices: readonly Notice[];
}

/** タブに置いた分を捨てる。ログアウトと、フォローを変えたときに呼ぶ。 */
export function forgetNotices(): void {
  try {
    sessionStorage.removeItem(CACHE_KEY);
  } catch {
    // 置けない端末では、捨てるものも無い。
  }
}

function recall(login: string): Loaded | null {
  try {
    const loaded = JSON.parse(
      sessionStorage.getItem(CACHE_KEY) ?? "null"
    ) as Loaded | null;
    return loaded?.login === login ? loaded : null;
  } catch {
    return null;
  }
}

function keep(loaded: Loaded): void {
  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify(loaded));
  } catch {
    // 置けなければ、次のページでも引く。
  }
}

const BADGES: Record<NoticeKind, IconName> = {
  live: "person",
  deadline: "deadline",
  collection: "studio",
  entries: "entries",
};

export class NoticeBell {
  readonly #t = noticeMessages(pageLocale());
  readonly #login: string;
  readonly #toggle: HTMLButtonElement;
  readonly #menu: DropdownMenu;
  readonly #timer: number;
  #loaded: Loaded | null;
  #loading = false;
  #failed = false;

  constructor(host: HTMLElement, login: string) {
    this.#login = login;
    this.#toggle = document.createElement("button");
    this.#toggle.type = "button";
    this.#toggle.className = "notice-bell";
    this.#toggle.innerHTML = ICONS.notices;

    this.#menu = new DropdownMenu(host, this.#toggle, {
      id: "site-notices",
      label: this.#t.notices,
      labelFor: (open) =>
        open
          ? this.#t.closeNotices
          : this.#hasUnread()
            ? this.#t.noticesUnread
            : this.#t.notices,
    });
    this.#menu.panel.classList.add("notice-panel");
    this.#menu.panel.addEventListener("beforetoggle", (event) => {
      if ((event as ToggleEvent).newState !== "open") return;
      this.#renderList();
      this.#markSeen();
      void this.#refresh();
    });

    this.#loaded = recall(login);
    this.#renderDot();
    void this.#refresh();
    this.#timer = window.setInterval(() => void this.#refresh(), POLL_MS);
    document.addEventListener("visibilitychange", this.#onVisible);
  }

  /** 引き直すのをやめる。ログアウトで部品ごと捨てるときに呼ぶ。 */
  stop(): void {
    window.clearInterval(this.#timer);
    document.removeEventListener("visibilitychange", this.#onVisible);
  }

  readonly #onVisible = (): void => void this.#refresh();

  /** 古くなっていれば引き直す。裏のタブでは引かない。 */
  async #refresh(): Promise<void> {
    if (
      this.#loading ||
      document.visibilityState !== "visible" ||
      (this.#loaded !== null && Date.now() - this.#loaded.loadedAt < FRESH_MS)
    )
      return;
    this.#loading = true;
    this.#failed = false;
    try {
      const response = await fetch("/api/notices", {
        headers: { Accept: "application/json" },
      });
      if (!response.ok) throw new Error(String(response.status));
      const { at, notices } = (await response.json()) as Pick<
        Loaded,
        "at" | "notices"
      >;
      this.#loaded = { login: this.#login, at, loadedAt: Date.now(), notices };
      keep(this.#loaded);
    } catch {
      this.#failed = true;
    }
    this.#loading = false;
    if (this.#menu.isOpen) {
      this.#renderList();
      this.#markSeen();
    }
    this.#renderDot();
  }

  #hasUnread(): boolean {
    return this.#loaded?.notices.some(({ unread }) => unread) ?? false;
  }

  /** いま出している分を見たことにする。届かなければ、次に引いたときにまた未読で出る。 */
  #markSeen(): void {
    const loaded = this.#loaded;
    if (loaded === null || !this.#hasUnread()) return;
    this.#loaded = {
      ...loaded,
      notices: loaded.notices.map((notice) => ({ ...notice, unread: false })),
    };
    keep(this.#loaded);
    this.#renderDot();
    void fetch("/api/notices/seen", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ at: loaded.at }),
      // 開いてすぐ行を押して移っても届くようにする。
      keepalive: true,
    }).catch(() => undefined);
  }

  /** 未読の印。ライブがあれば琥珀、ほかは主色。 */
  #renderDot(): void {
    const unread = this.#loaded?.notices.filter((notice) => notice.unread);
    this.#toggle.dataset.unread =
      unread === undefined || unread.length === 0
        ? "none"
        : unread.some(({ kind }) => kind === "live")
          ? "live"
          : "some";
    this.#menu.renderLabel();
  }

  #renderList(): void {
    const body = this.#menu.body;
    const notices = this.#loaded?.notices ?? [];
    if (notices.length > 0) {
      body.replaceChildren(...notices.map((notice) => this.#row(notice)));
      return;
    }
    const note = document.createElement("p");
    note.className = "menu-note";
    note.textContent =
      this.#loaded !== null
        ? this.#t.noNotices
        : this.#failed
          ? this.#t.loadFailed
          : this.#t.loading;
    body.replaceChildren(note);
  }

  #row(notice: Notice): HTMLAnchorElement {
    const { kind } = notice;
    const link = document.createElement("a");
    link.className = "menu-item notice";
    link.href = pagePath(notice.href);
    link.dataset.kind = kind;
    if (notice.unread) link.dataset.unread = "";

    const picture = span("notice-picture");
    if (notice.imageUrl !== null)
      picture.appendChild(image(notice.imageUrl, 64));
    const badge = span("notice-badge");
    if (kind === "live" && notice.avatarUrl !== null)
      badge.appendChild(image(notice.avatarUrl, 24));
    else badge.innerHTML = ICONS[BADGES[kind]];
    // 絵だけでは伝わらない種類を、読み上げとホバーに渡す。
    if (kind !== "live") link.title = this.#t[kind];
    picture.appendChild(badge);

    const text = span("notice-text");
    text.appendChild(span("notice-from", notice.from));
    text.appendChild(span("notice-title", notice.title));
    if (kind === "live") text.appendChild(span("notice-live", this.#t.live));
    if (notice.fresh > 0)
      text.appendChild(span("notice-fresh", `+${notice.fresh}`));

    const now = Date.now();
    const time = document.createElement("time");
    time.className = "notice-time";
    time.dateTime = new Date(notice.deadlineAt ?? notice.at).toISOString();
    time.textContent =
      notice.deadlineAt === null
        ? timeSince(notice.at, now, pageLocale())
        : timeLeft(notice.deadlineAt, now, pageLocale());

    for (const part of [picture, text, time]) link.appendChild(part);
    return link;
  }
}

function span(className: string, text?: string): HTMLSpanElement {
  const element = document.createElement("span");
  element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

/** 飾りの絵。名前は隣の文字が持つ。 */
function image(src: string, size: number): HTMLImageElement {
  const element = document.createElement("img");
  element.src = src;
  element.alt = "";
  element.width = size;
  element.height = size;
  return element;
}
