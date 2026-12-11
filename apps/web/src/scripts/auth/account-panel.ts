/**
 * 帯の右端のメニューのアカウントの節 (要件 3.6 / #56 / #87 の段階 2 → #635 / ADR 0099 決定 5)。
 *
 * メニューの器と「その他」の群 (ソースコード・規約・稼働状況・明暗) は HTML に描いた
 * `popover` (components/BarMenu.astro)。作品ページとエディタで同じ部品で、未ログインでも
 * JS が無くても開く (ソースの入手経路 — ADR 0022)。**ここはその器の後ろにアカウントの節を
 * 足すだけ**を受け持つ。HTML を閲覧者ごとに変えない (共有キャッシュ — ADR 0011 / 0033)
 * ので、誰としてログインしているかは no-store の API から引いて JS で描く。
 *
 * `gist` scope は**ユーザーの全 Gist への書き込み権限**になる。認可画面へ送り出す前に
 * その意味と、本サービスが何を触るかを必ず見せる義務があるので、ボタンを押すと
 * まず説明が出て、そこから改めて GitHub へ進む形にする (押した瞬間に飛ばさない)。
 *
 * トークンはブラウザに来ない (ADR 0009)。ここが知るのは「誰としてログインしているか」だけ。
 *
 * 並び (ADR 0099 決定 5): 器に描いた群 → 区切り → `@login`・自分のページ・いいねした作品・
 * スタジオ (未ログインは GitHub でログイン) → 持ち主が足す項目 (エディタの設定) → 区切り →
 * ログアウト。上から下へ、見るだけのものから戻せない操作へ向かう。
 */

import "../../styles/account-panel.css";

import { LIKES_PATH, userPath } from "../../lib/sketches/content";
import { STUDIOS_PATH } from "../../lib/studios/paths";
import { buildConsentDialog } from "./consent-dialog";
import { makeMenuItem, makeMenuLink, makeMenuSeparator } from "../ui/menu";
import { setToolbarButtonIcon } from "../ui/toolbar-button";

/** 認可の結果を伝えるクエリ (`callback.ts` が付ける)。 */
const AUTH_RESULT_PARAM = "auth";

const FAILURE_MESSAGES: Record<string, string> = {
  denied: "GitHub での認可がキャンセルされました",
  invalid_state: "認証の経路が確認できませんでした。もう一度お試しください",
  failed: "GitHub との認証に失敗しました。時間をおいてお試しください",
};

interface Viewer {
  readonly id: number;
  readonly login: string;
  readonly avatarUrl: string | null;
}

/** 同じタブで移るリンク (`makeMenuLink` の既定は別タブ — 外へ出る Gist 向け)。 */
function sameTabLink(
  label: string,
  icon: Parameters<typeof makeMenuLink>[0]["icon"],
  href: string
): HTMLAnchorElement {
  const link = makeMenuLink({ label, icon });
  link.href = href;
  link.removeAttribute("target");
  link.removeAttribute("rel");
  return link;
}

export class AccountPanel {
  readonly #host: HTMLElement;
  readonly #toggle: HTMLButtonElement;
  readonly #panel: HTMLElement;
  readonly #consent: HTMLDialogElement;
  /** 誰としてログインしているか。アイコンでは言えないので文字で持つ。 */
  readonly #who: HTMLParagraphElement;
  readonly #mine: HTMLAnchorElement;
  readonly #likes: HTMLAnchorElement;
  readonly #studios: HTMLAnchorElement;
  /** 持ち主が足す項目の置き場 (エディタの設定)。 */
  readonly #extras: HTMLElement;
  readonly #logoutSeparator: HTMLElement;
  readonly #loginItem: HTMLButtonElement;
  readonly #logoutItem: HTMLButtonElement;
  #viewer: Viewer | null = null;
  /** ログイン状態を一度でも引き終えたか。 */
  #ready = false;
  readonly #viewerListeners: ((login: string | null) => void)[] = [];

  /**
   * @param host BarMenu.astro の器 (`.bar-menu-host`)。開閉のボタン・`popover`・
   *   アカウントの節の置き場はそこに描いてある。
   */
  constructor(host: HTMLElement) {
    this.#host = host;
    const toggle = host.querySelector<HTMLButtonElement>(
      "#account-menu-toggle"
    );
    const panel = host.querySelector<HTMLElement>("#account-menu");
    const section = host.querySelector<HTMLElement>("#bar-menu-account");
    if (toggle === null || panel === null || section === null) {
      throw new Error("帯の右端のメニュー (BarMenu.astro) がありません");
    }
    this.#toggle = toggle;
    this.#panel = panel;

    this.#consent = buildConsentDialog();

    this.#who = document.createElement("p");
    this.#who.className = "menu-note";
    this.#who.id = "account-login-name";

    this.#mine = sameTabLink("自分のページ", "person", "/");
    // いいねした作品は本人にだけ見せる (ADR 0033 の決定 6)。行き先は誰でも同じ URL で、
    // 中身をセッションで引く — 入口もログイン中の人にしか出ないここに置く。
    this.#likes = sameTabLink("いいねした作品", "heart", LIKES_PATH);
    // 自分のスタジオ (#207 / #282)。中身はセッションの本人で引くので、これも誰でも同じ URL。
    this.#studios = sameTabLink("スタジオ", "studio", STUDIOS_PATH);

    this.#extras = document.createElement("div");
    this.#extras.className = "menu-group";

    this.#loginItem = makeMenuItem({
      id: "login",
      icon: "github",
      label: "GitHub でログイン",
      // 押した瞬間には飛ばさない。何を許すことになるかを先に読ませる (要件 3.6)。
      onClick: () => this.#consent.showModal(),
    });

    this.#logoutSeparator = makeMenuSeparator();
    this.#logoutItem = makeMenuItem({
      id: "logout",
      icon: "logout",
      label: "ログアウト",
      onClick: () => void this.#logout(),
    });

    for (const node of [
      makeMenuSeparator(),
      this.#who,
      this.#mine,
      this.#likes,
      this.#studios,
      this.#loginItem,
      this.#extras,
      this.#logoutSeparator,
      this.#logoutItem,
    ]) {
      section.appendChild(node);
    }
    section.hidden = false;
    // ダイアログはメニューの外へ置く。メニューを閉じても開いたままでいる必要がある。
    this.#host.appendChild(this.#consent);

    // 項目を押したら閉じる。開いた先 (ダイアログ・ドロワー) にメニューが重なったまま
    // 残らないようにする。委譲で受けるので、後から足された項目にも効く。
    this.#panel.addEventListener("click", (event) => {
      const target = event.target;
      if (target instanceof Element && target.closest(".menu-item") !== null) {
        this.#panel.hidePopover();
      }
    });
    this.#panel.addEventListener("toggle", () => this.#renderToggle());
    // 外を押せば閉じる (popover の light dismiss)。ただし実行 iframe の上を押したときは
    // この文書にイベントが来ないので、フォーカスがこの窓から外れたことで閉じる。
    window.addEventListener("blur", () => {
      if (this.#panel.matches(":popover-open")) this.#panel.hidePopover();
    });

    this.#render();
  }

  /**
   * メニューへ項目を足す (アカウントに属さないもの)。
   *
   * 足された項目は**ログイン状態が変わっても消えない**。ログインの有無で入れ替わる
   * のはアカウントの行とログイン / ログアウトだけで、設定はどちらでも要る。
   */
  addItem(item: HTMLElement): void {
    this.#extras.appendChild(item);
    this.#render();
  }

  /**
   * ログイン状態が分かるたびに、誰としてログインしているか (していなければ null) を渡す。
   *
   * ログイン中にだけ出す導線が、このパネルの外にもある。既に引き終えていれば、その場で
   * 一度呼ぶ — 足す側と引く側は互いを待たずに走るので、どちらが先でも取りこぼさない。
   */
  onViewerChange(listener: (login: string | null) => void): void {
    this.#viewerListeners.push(listener);
    if (this.#ready) listener(this.#viewer?.login ?? null);
  }

  /** ログイン状態を引き直して描く。 */
  async refresh(): Promise<void> {
    try {
      const response = await fetch("/api/auth/session", {
        headers: { Accept: "application/json" },
      });
      if (!response.ok) throw new Error(String(response.status));
      const body = (await response.json()) as { user: Viewer | null };
      this.#viewer = body.user;
    } catch {
      // 通信できないだけで画面を止めない。未ログイン扱いで描く。
      this.#viewer = null;
    }
    this.#render();
    this.#ready = true;
    for (const listener of this.#viewerListeners) {
      listener(this.#viewer?.login ?? null);
    }
    // ログイン状態を引き終えたことを DOM に出す (ログインの導線が出てよい時点 — #51)。
    this.#host.dataset.ready = "true";
  }

  /**
   * URL に残った認可結果を読み、失敗していればその文言を返す。
   *
   * 読んだあとはクエリを消す。リロードのたびに同じ知らせが出るのを防ぐため。
   *
   * 見せ方はこのパネルの役目ではない。失敗は**もう終わった出来事**で、もう一度
   * ログインすれば済む — 出し先はトースト (#41 の 5)。
   */
  static takeFailureMessage(): string | null {
    const url = new URL(window.location.href);
    const result = url.searchParams.get(AUTH_RESULT_PARAM);
    if (result === null) return null;

    url.searchParams.delete(AUTH_RESULT_PARAM);
    window.history.replaceState(null, "", url.href);

    return FAILURE_MESSAGES[result] ?? null;
  }

  /** 開閉ボタンの名前。誰のメニューかは分かるときだけ添える。 */
  #renderToggle(): void {
    const who = this.#viewer === null ? "" : ` (${this.#viewer.login})`;
    const open = this.#panel.matches(":popover-open");
    const label = open ? `メニューを閉じる${who}` : `メニューを開く${who}`;
    this.#toggle.title = label;
    this.#toggle.setAttribute("aria-label", label);
    // popovertarget のボタンは開閉を支援技術へ渡すが、属性には出さない。外から読める
    // よう (E2E・スタイル) に明示する。
    this.#toggle.setAttribute("aria-expanded", String(open));
    this.#toggle.classList.toggle("is-active", open);
  }

  #render(): void {
    const viewer = this.#viewer;

    // アイコンはログインしていればアバター、していなければ人。
    if (viewer?.avatarUrl != null) {
      const avatar = document.createElement("img");
      avatar.className = "account-avatar";
      avatar.src = viewer.avatarUrl;
      // 名前はボタンの `aria-label` が持つ。画像は装飾として外す。
      avatar.alt = "";
      avatar.width = 20;
      avatar.height = 20;
      // 読めなかったときに空のボタンにならないよう、人のアイコンへ戻す。
      avatar.addEventListener("error", () => {
        setToolbarButtonIcon(this.#toggle, "person");
      });
      this.#toggle.replaceChildren(avatar);
    } else {
      setToolbarButtonIcon(this.#toggle, "person");
    }
    this.#renderToggle();

    const signedIn = viewer !== null;
    // アイコンだけでは分からない「誰としてログインしているか」を文字で出す。
    this.#who.textContent = signedIn ? `@${viewer.login}` : "";
    this.#who.hidden = !signedIn;
    if (signedIn) this.#mine.href = userPath(viewer.login);
    this.#mine.hidden = !signedIn;
    this.#likes.hidden = !signedIn;
    this.#studios.hidden = !signedIn;

    this.#loginItem.hidden = signedIn;
    this.#logoutItem.hidden = !signedIn;
    // ログアウトの手前の区切りは、ログアウトがあるときだけ。
    this.#logoutSeparator.hidden = !signedIn;

    // 足された項目が 1 つも無ければ器ごと隠す。
    this.#extras.hidden = this.#extras.querySelector(".menu-item") === null;
  }

  async #logout(): Promise<void> {
    try {
      // 同一オリジンへの POST。サーバ側は Origin / Sec-Fetch-Site を見る (ADR 0008)。
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      // 失敗しても状態を引き直せば実態に追いつく。
    }
    await this.refresh();
  }
}
