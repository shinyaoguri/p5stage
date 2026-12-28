/**
 * サイト共通ヘッダーのログイン欄 (UI 刷新 U-1 / #163)。
 *
 * **HTML には描かず、ここで後から描く。** 一覧も公開の作品ページも共有キャッシュ
 * (`s-maxage=60`) に載るので、閲覧者ごとに違う HTML を返すと他人のログイン状態が
 * 配られてしまう。作品ページの作者向け操作 (`SketchActions`) と同じ理由。
 *
 * 引けなければ何も出さない。ヘッダーのログイン欄が欠けても閲覧は壊れない。
 */

import { siteMessages } from "../../lib/i18n/site";
import {
  FOLLOWING_PATH,
  LIKES_PATH,
  userPath,
} from "../../lib/sketches/content";
import { STUDIOS_PATH } from "../../lib/studios/paths";
import { buildConsentDialog } from "./consent-dialog";
import { forgetNotices, NoticeBell } from "../notices/notice-bell";
import { discardVisit } from "../stats/visits";
import { pageLocale, pagePath } from "../ui/page-locale";
import { DropdownMenu, makeMenuItem, makeMenuLink } from "../ui/menu";

/** ログインしている人のうち、ヘッダーに要るもの。 */
interface Viewer {
  readonly login: string;
  readonly avatarUrl: string | null;
}

/** いまログインしている人。引けなければ undefined (何も描かない)。 */
async function currentViewer(): Promise<Viewer | null | undefined> {
  try {
    const response = await fetch("/api/auth/session", {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return undefined;
    const body = (await response.json()) as { user: Viewer | null };
    return body.user;
  } catch {
    return undefined;
  }
}

export class SiteAccount {
  readonly #host: HTMLElement;
  readonly #t = siteMessages(pageLocale());

  #bell: NoticeBell | null = null;

  constructor(host: HTMLElement) {
    this.#host = host;
  }

  /** ログイン状態を引いて描く。描き終えたら `data-ready` を立てる (E2E の待ち合わせ)。 */
  async refresh(): Promise<void> {
    const viewer = await currentViewer();
    this.#bell?.stop();
    this.#bell = null;
    this.#host.replaceChildren();
    if (viewer === null) this.#renderLogin();
    else if (viewer !== undefined) this.#renderViewer(viewer);
    this.#host.dataset.ready = "true";
  }

  /** 未ログイン: 同意ダイアログを挟んでから認可へ (要件 3.6)。 */
  #renderLogin(): void {
    const consent = buildConsentDialog();
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button button-dense";
    button.textContent = this.#t.logIn;
    button.addEventListener("click", () => consent.showModal());
    // `append` は Workers の型 (HTMLRewriter の Element) と衝突するので使わない。
    for (const node of [button, consent]) this.#host.appendChild(node);
  }

  /** ログイン中: お知らせのベルと、アバターから開くメニュー。 */
  #renderViewer(viewer: Viewer): void {
    // フォローとお知らせを出していない環境では、ヘッダーがこの印を付ける (#1561)。
    const showNotices = this.#host.dataset.hideNotices === undefined;
    if (showNotices) {
      const bellHost = document.createElement("div");
      this.#host.appendChild(bellHost);
      this.#bell = new NoticeBell(bellHost, viewer.login);
    }
    const menuHost = document.createElement("div");
    this.#host.appendChild(menuHost);

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "site-account-toggle";

    if (viewer.avatarUrl !== null) {
      const avatar = document.createElement("img");
      avatar.className = "site-avatar";
      avatar.src = viewer.avatarUrl;
      avatar.alt = "";
      avatar.width = 28;
      avatar.height = 28;
      toggle.appendChild(avatar);
    } else {
      toggle.textContent = viewer.login;
    }

    const menu = new DropdownMenu(menuHost, toggle, {
      id: "site-account-menu",
      label: this.#t.account,
      labelFor: (open) =>
        open ? this.#t.closeAccountMenu : this.#t.accountMenu(viewer.login),
    });

    const who = document.createElement("p");
    who.className = "menu-note";
    who.textContent = `@${viewer.login}`;

    // 自分のページは同じタブで開く (`makeMenuLink` の既定は別タブ — 外へ出る
    // Gist のような行き先向け)。
    const mine = makeMenuLink({ label: this.#t.myPage, icon: "person" });
    mine.href = pagePath(userPath(viewer.login));
    mine.removeAttribute("target");
    mine.removeAttribute("rel");

    // いいねした作品は本人にだけ見せる (ADR 0033 の決定 6)。行き先は誰でも同じ
    // URL で、中身をセッションで引く — 入口もログイン中の人にしか出ないここに置く。
    const likes = makeMenuLink({ label: this.#t.likedSketches, icon: "heart" });
    likes.href = pagePath(LIKES_PATH);
    likes.removeAttribute("target");
    likes.removeAttribute("rel");

    const following = makeMenuLink({
      label: this.#t.following,
      icon: "following",
    });
    following.href = pagePath(FOLLOWING_PATH);
    following.removeAttribute("target");
    following.removeAttribute("rel");
    following.hidden = !showNotices;

    // 自分のスタジオ (#207 / #282)。中身はセッションの本人で引くので、これも誰でも同じ URL。
    const studios = makeMenuLink({ label: this.#t.studios, icon: "studio" });
    studios.href = pagePath(STUDIOS_PATH);
    studios.removeAttribute("target");
    studios.removeAttribute("rel");

    const logout = makeMenuItem({
      label: this.#t.logOut,
      icon: "logout",
      onClick: () => void this.#logout(),
    });

    // スタジオを提供していない環境では、ヘッダーがこの印を付ける (#1172)。
    studios.hidden = this.#host.dataset.hideStudios !== undefined;
    for (const node of [who, mine, likes, following, studios, logout]) {
      menu.body.appendChild(node);
    }
  }

  async #logout(): Promise<void> {
    // 研究用の記録の訪問は、次にログインする人へ引き継がない (ADR 0815 決定 5)。
    discardVisit();
    forgetNotices();
    try {
      // 同一オリジンへの POST。サーバ側は Origin / Sec-Fetch-Site を見る (ADR 0008)。
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      // 失敗しても引き直せば実態に追いつく。
    }
    await this.refresh();
  }
}
