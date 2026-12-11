/**
 * 作品ページの、ログインしている人にだけ出る操作 (#43 / Phase 4-3)。
 *
 * 作品ページは公開作品をエッジキャッシュに載せている (`s-maxage=60` — ADR 0011)。
 * ログイン状態で HTML を出し分けると**作者向けの姿が他人にも配られ**、`Vary: Cookie`
 * やキャッシュ無効化で逃げると今度はエッジが効かなくなる。どちらも取らず、
 * **HTML は誰に対しても同じままにしてクライアントが足す**。セッションの応答は
 * `private, no-store` なので混ざらない。
 *
 * 見比べるのは login ではなく GitHub の**数値 ID**。login は改名で変わる。
 *
 * ここで決まるのは**見せるかどうか**だけ。編集できるかは
 * `/api/sketches/:id/files` が `owner_id` で守っており (Phase 2-2 / 2-3)、
 * フォークできるかは `/api/sketches/:id/fork` が改めて確かめる。
 */

import "../../styles/sketch-actions.css";

import { editorPath } from "../../lib/sketches/content";
import {
  deleteConfirm,
  deleteSketch,
  DeleteSketchError,
} from "./delete-sketch";
import { askConfirm } from "../ui/confirm-dialog";
import { makeMenuItem } from "../ui/menu";
import type { ForkDialog } from "./fork-dialog";
import { createForkDialog } from "./fork-flow";
import { showGistLink } from "./gist-link";
import { EDIT_INFO_HASH } from "./info-popover";
import { LikeButton } from "./like-button";
import { ReportDialog, reportSender } from "./report-dialog";
import type { SketchShare } from "./sketch-share";
import { showViewCount } from "./view-count";

/**
 * 操作の置き場 (#466 / ADR 0079)。
 *
 * - `bar` … 帯の中。派生 (作者以外)・エディタで開く (作者)。引き終えた目印 (`data-ready`) もここに立てる
 * - `share` … 帯の「共有」(#711)。作者だと分かったら、公開範囲と「派生を作る」を足す
 * - `edit` … 「情報」の見出しの横。作者だと分かったら「編集」(エディタへのリンク) を足す
 * - `danger` … 「情報」の終わりの、区切りの下の節。削除を置き、作者だと分かったら出す
 * - `report` … 同じく区切りの下の節。通報を置き、ログインしていて作者でないと分かったら
 *   出す (#451 / ADR 0085)
 */
export interface SketchActionHosts {
  readonly bar: HTMLElement;
  readonly share?: SketchShare | null;
  readonly edit?: HTMLElement | null;
  readonly danger: HTMLElement | null;
  readonly report?: HTMLElement | null;
}

/** ログインしている人のうち、ここが要るのは数値 ID だけ。 */
interface Viewer {
  readonly id: number;
}

/** いまログインしている人。引けなければ null (未ログインと同じ姿で描く)。 */
async function currentViewer(): Promise<Viewer | null> {
  try {
    const response = await fetch("/api/auth/session", {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) throw new Error(String(response.status));
    const body = (await response.json()) as { user: Viewer | null };
    return body.user;
  } catch {
    // 通信できないだけで閲覧を壊さない。操作が出ないだけ。
    return null;
  }
}

export class SketchActions {
  readonly #root: HTMLElement;
  readonly #host: HTMLElement;
  readonly #share: SketchShare | null;
  readonly #edit: HTMLElement | null;
  readonly #danger: HTMLElement | null;
  readonly #report: HTMLElement | null;
  readonly #sketchId: string;
  /** 作者の GitHub 数値 ID。読めなければ null (誰にも作者向けの操作を出さない)。 */
  readonly #ownerId: number | null;
  /** Gist が消えて凍結した作品 (ADR 0026)。続きは作れない。 */
  readonly #frozen: boolean;
  #forkDialog: ForkDialog | null = null;
  /** 上のダイアログを作ったときの公開範囲。作者はこのページで変えられる (#711)。 */
  #forkDialogPublic: boolean | null = null;
  #reportDialog: ReportDialog | null = null;

  constructor(root: HTMLElement, hosts: SketchActionHosts) {
    this.#root = root;
    this.#host = hosts.bar;
    this.#share = hosts.share ?? null;
    this.#edit = hosts.edit ?? null;
    this.#danger = hosts.danger;
    this.#report = hosts.report ?? null;
    this.#sketchId = root.dataset.sketchId ?? "";
    this.#frozen = root.dataset.frozen === "1";

    const ownerId = Number(root.dataset.ownerId);
    this.#ownerId = Number.isSafeInteger(ownerId) ? ownerId : null;
  }

  /**
   * ログイン状態を引いて、その人にできることを足す。
   *
   * 返すのは「見ているのが作者本人か」。閲覧の知らせ (`view-beacon.ts`) が、作者本人の
   * 閲覧を送らないために使う (ADR 0033 の決定 3)。未ログイン・引けなかったときは
   * `false` (作者だと確かめられた人だけを外す)。
   */
  async refresh(): Promise<{ readonly own: boolean }> {
    const viewer = await currentViewer();
    let own = false;
    if (viewer !== null && this.#sketchId !== "") {
      own = this.#ownerId !== null && viewer.id === this.#ownerId;
      if (own) {
        this.#host.appendChild(this.#editLink());
        this.#edit?.appendChild(this.#infoEditLink());
      }
      // 閲覧数は作者にだけ見せる (ADR 0033 の決定 6)。HTML には数が無く、ここで
      // 作者だと分かってから引く。待たない — ほかの操作の出現を遅らせない。
      const views = document.getElementById("sketch-views");
      if (own && views !== null) void showViewCount(views, this.#sketchId);
      // Gist へのリンク (#445) と公開範囲の切り替え (#711) も作者にだけ。HTML には Gist の
      // 場所が無く、公開範囲は古いことがあるので、ここで引く。待たない。
      if (own) void this.#showOwnerView();
      // いいねは作者以外にだけ押せる (ADR 0033 の決定 1)。セッションを引き直さないよう
      // ここで引いた viewer を使い回す。待たない — ほかの操作の出現を遅らせない。
      const like = document.getElementById("sketch-like");
      if (!own && like !== null) {
        void new LikeButton(like, this.#sketchId, this.#frozen).attach();
      }
      /*
       * 凍結した作品では出さない。続きを作らない決まりで、複製の元の Gist も無い。
       *
       * 過去の版を見ているときも見せない。派生は版を選べず、**必ず最新から**分かれる
       * (親の Gist の今の中身を読んで写す)。過去の版を見ている
       * 人に見せると、押した結果が見ているものと違うことになる。版はシークバーで
       * 行き来する (#399) ので、ここでは置くだけにして、隠すのは CSS が
       * `data-past` を見て行う (styles/sketch-view.css)。
       */
      if (!this.#frozen) {
        // 作者の派生は「共有」の中 (自分の作品で次にすることは編集)。ほかの人には帯に出す。
        if (!own) this.#host.appendChild(this.#forkButton());
        else this.#share?.addFork(() => this.#openForkDialog(true));
      }
      // 作者は凍結しているかに関わらず消せる (#165 / ADR 0026、#387 / ADR 0060)。
      // ほかの操作から離し、「情報」の区切りの下に置く (#712)。過去の版を見ている
      // ときは見せない (同じく CSS) — 消えるのは版ではなく作品ごとなので、版を見て
      // いる画面に置くと何が消えるのかを取り違える。
      if (own && this.#danger !== null) {
        this.#danger.appendChild(this.#deleteButton());
        this.#danger.hidden = false;
      }
      // 通報は作者以外にだけ (#451 / ADR 0085)。凍結した作品・過去の版を見ているときも
      // 出す — 問題のある中身は消えていない。
      if (!own && this.#report !== null) {
        this.#report.appendChild(this.#reportButton());
        this.#report.hidden = false;
      }
    }
    /*
     * 引き終えたことを DOM に出す (`AccountPanel` と同じ目印)。
     *
     * これが無いと「まだ引いていない」と「引いた結果、出ない」を外から区別できない。
     */
    this.#host.dataset.ready = "true";
    return { own };
  }

  /** 作者への応答を引いて、Gist のリンクと公開範囲の切り替えを出す。 */
  async #showOwnerView(): Promise<void> {
    let body: unknown;
    try {
      const response = await fetch(
        `/api/sketches/${encodeURIComponent(this.#sketchId)}`,
        { headers: { Accept: "application/json" } }
      );
      if (!response.ok) return;
      body = await response.json();
    } catch {
      // 通信できないだけで閲覧を壊さない。リンクと切り替えが出ないだけ。
      return;
    }
    const gist = document.getElementById("sketch-gist");
    if (gist instanceof HTMLAnchorElement) showGistLink(gist, body);
    this.#share?.manage((body as { sketch?: unknown } | null)?.sketch);
  }

  /**
   * エディタで開くリンク。
   *
   * 狭い画面では短い「編集」を見せ、元の文言は読み上げ用に残す (#670 —
   * styles/sketch-bar.css)。短い方は読み上げない (名前は元の文言だけ)。
   */
  #editLink(): HTMLAnchorElement {
    const link = document.createElement("a");
    link.className = "button button-dense";
    link.id = "sketch-edit-link";
    link.href = editorPath(this.#sketchId);
    const full = document.createElement("span");
    full.className = "sketch-edit-label";
    full.textContent = "エディタで開く";
    const short = document.createElement("span");
    short.className = "sketch-edit-short";
    short.setAttribute("aria-hidden", "true");
    short.textContent = "編集";
    link.appendChild(full);
    link.appendChild(short);
    return link;
  }

  /** 「情報」の編集。書く所はエディタにしか無いので、そこで編集のドロワーを開く (#712)。 */
  #infoEditLink(): HTMLAnchorElement {
    const link = document.createElement("a");
    link.className = "button button-dense";
    link.id = "sketch-info-edit";
    link.href = `${editorPath(this.#sketchId)}${EDIT_INFO_HASH}`;
    link.textContent = "編集";
    return link;
  }

  /**
   * 派生を作るボタン (作者以外)。押すと確認が出る (押した瞬間には何も作らない)。
   *
   * 言葉は相手によらず「派生」(ADR 0041)。GitHub 上のフォークになるかは経路で
   * 変わる (自分の Gist は自分で fork できない — #44) ので、ボタンでは名乗らず、
   * ダイアログの本文で説明する。
   */
  #forkButton(): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    // 派生は作品ページでいちばん前に出す操作 (主色の塗り — #466)。
    button.className = "button button-primary button-dense";
    button.id = "sketch-fork-button";
    button.textContent = "派生させる";
    button.addEventListener("click", () => this.#openForkDialog(false));
    return button;
  }

  #openForkDialog(own: boolean): void {
    // 作るのは押されたときだけ。閲覧するだけの人に DOM を積まない。ダイアログは引き継ぐ
    // 公開範囲を言うので、作った後に変わっていたら作り直す。
    const isPublic = this.#root.dataset.visibility === "public";
    if (this.#forkDialog === null || this.#forkDialogPublic !== isPublic) {
      this.#forkDialog?.remove();
      this.#forkDialog = createForkDialog({
        sketchId: this.#sketchId,
        own,
        isPublic,
      });
      this.#forkDialogPublic = isPublic;
    }
    this.#forkDialog.open();
  }

  /** 通報のボタン。押すと理由を選ぶダイアログが開く (押した瞬間には何も送らない)。 */
  #reportButton(): HTMLButtonElement {
    const button = makeMenuItem({
      id: "sketch-report-button",
      icon: "alert",
      label: "この作品を通報",
    });
    button.addEventListener("click", () => {
      // 作るのは最初に押されたときだけ。閲覧するだけの人に DOM を積まない。
      this.#reportDialog ??= new ReportDialog(reportSender(this.#sketchId));
      this.#reportDialog.open();
    });
    return button;
  }

  /** 作品を消すボタン。確認を挟み、消えたら作者のページへ移る。 */
  #deleteButton(): HTMLButtonElement {
    const button = makeMenuItem({
      id: "sketch-delete-button",
      icon: "trash",
      label: "この作品を削除",
    });
    // 消せなかった理由は確認のダイアログの中に出し、開いたままにする (#471)。
    button.addEventListener("click", () => {
      void askConfirm({
        ...deleteConfirm(this.#frozen),
        run: async () => {
          let next: string;
          try {
            next = await deleteSketch(this.#sketchId);
          } catch (error) {
            return error instanceof DeleteSketchError
              ? error.message
              : "削除できませんでした";
          }
          window.location.href = next;
          return null;
        },
      });
    });
    return button;
  }
}
