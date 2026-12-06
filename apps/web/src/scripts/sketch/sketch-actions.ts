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
import { isLicense, type License } from "../../lib/sketches/license";
import { confirmTerms } from "../legal/terms-dialog";
import { retryAfterTerms } from "../legal/terms-required";
import {
  DELETE_CONFIRM,
  deleteSketch,
  DeleteSketchError,
} from "./delete-sketch";
import { ForkDialog } from "./fork-dialog";
import { ForkError, forkSketch } from "./fork-sketch";
import { loadLicenseState } from "./license-change";
import { LikeButton } from "./like-button";
import { showViewCount } from "./view-count";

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
  readonly #host: HTMLElement;
  readonly #sketchId: string;
  /** 作者の GitHub 数値 ID。読めなければ null (誰にも作者向けの操作を出さない)。 */
  readonly #ownerId: number | null;
  /** 過去の版を見ているか。 */
  readonly #past: boolean;
  /** 公開作品か。フォークの断り書きに使う。 */
  readonly #isPublic: boolean;
  /** Gist が消えて凍結した作品 (ADR 0026)。続きは作れない。 */
  readonly #frozen: boolean;
  /**
   * 作品の今のライセンス (#289)。派生のダイアログの選択肢を決める。未指定・読めなければ
   * null。HTML (`data-license`) は誰に対しても同じ値で、共有キャッシュに載ってよい。
   */
  readonly #license: License | null;
  #forkDialog: ForkDialog | null = null;

  constructor(root: HTMLElement, host: HTMLElement) {
    this.#host = host;
    this.#sketchId = root.dataset.sketchId ?? "";
    this.#past = root.dataset.past === "1";
    this.#isPublic = root.dataset.visibility === "public";
    this.#frozen = root.dataset.frozen === "1";
    const license = root.dataset.license;
    this.#license = isLicense(license) ? license : null;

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
      if (own) this.#host.appendChild(this.#editLink());
      // 閲覧数は作者にだけ見せる (ADR 0033 の決定 6)。HTML には数が無く、ここで
      // 作者だと分かってから引く。待たない — ほかの操作の出現を遅らせない。
      const views = document.getElementById("sketch-views");
      if (own && views !== null) void showViewCount(views, this.#sketchId);
      // いいねは作者以外にだけ押せる (ADR 0033 の決定 1)。セッションを引き直さないよう
      // ここで引いた viewer を使い回す。待たない — ほかの操作の出現を遅らせない。
      const like = document.getElementById("sketch-like");
      if (!own && like !== null) {
        void new LikeButton(like, this.#sketchId, this.#frozen).attach();
      }
      /*
       * 過去の版を見ているときは出さない。
       *
       * 派生は版を選べず、**必ず最新から**分かれる (fork API の制約に合わせて
       * 複製の側も揃えてある — #44)。`?rev=` を指定して見ている人にボタンを
       * 出すと、押した結果が見ているものと違うことになる。
       *
       * 凍結した作品でも出さない。続きを作らない決まりで、複製の元の Gist も無い。
       */
      if (!this.#past && !this.#frozen) {
        this.#host.appendChild(this.#forkButton(own));
      }
      // 凍結した作品は作者が消せる (#165 / ADR 0026)。凍結していない作品は消せない。
      if (own && this.#frozen) this.#host.appendChild(this.#deleteButton());
    }
    /*
     * 引き終えたことを DOM に出す (`AccountPanel` と同じ印)。
     *
     * これが無いと「まだ引いていない」と「引いた結果、出ない」を外から区別できない。
     */
    this.#host.dataset.ready = "true";
    return { own };
  }

  /** エディタで開くリンク。 */
  #editLink(): HTMLAnchorElement {
    const link = document.createElement("a");
    link.className = "sketch-action";
    link.id = "sketch-edit-link";
    link.href = editorPath(this.#sketchId);
    link.textContent = "エディタで開く";
    return link;
  }

  /**
   * 派生を作るボタン。押すと確認が出る (押した瞬間には何も作らない)。
   *
   * 言葉は相手によらず「派生」(ADR 0041)。GitHub 上のフォークになるかは経路で
   * 変わる (自分の Gist は自分で fork できない — #44) ので、ボタンでは名乗らず、
   * ダイアログの本文で説明する。id だけは経路ごとに分けたまま (E2E が見分ける)。
   */
  #forkButton(own: boolean): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "sketch-action";
    button.id = own ? "sketch-copy-button" : "sketch-fork-button";
    button.textContent = "派生させる";
    button.addEventListener("click", () => this.#openForkDialog(own));
    return button;
  }

  #openForkDialog(own: boolean): void {
    // 作るのは最初に押されたときだけ。閲覧するだけの人に DOM を積まない。
    this.#forkDialog ??= new ForkDialog((license) => this.#fork(license), {
      own,
      isPublic: this.#isPublic,
      parentLicense: this.#license,
      // 自分の作品から派生させるときの範囲は、元の作品が今変えられる範囲 (系譜を
      // さかのぼって決まる)。HTML には無いので、持ち主にだけ答える口から引く。今の
      // ライセンスも一緒に来る (HTML の値は共有キャッシュ越しに古いことがある)。
      loadOwnState: own ? () => loadLicenseState(this.#sketchId) : undefined,
    });
    this.#forkDialog.open();
  }

  /** 凍結した作品を消すボタン。確認を挟み、消えたら作者のページへ移る。 */
  #deleteButton(): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "sketch-action";
    button.id = "sketch-delete-button";
    button.textContent = "この作品を削除";
    button.addEventListener("click", () => {
      if (!window.confirm(DELETE_CONFIRM)) return;
      button.disabled = true;
      deleteSketch(this.#sketchId).then(
        (next) => {
          window.location.href = next;
        },
        (error: unknown) => {
          button.disabled = false;
          window.alert(
            error instanceof DeleteSketchError
              ? error.message
              : "削除できませんでした"
          );
        }
      );
    });
    return button;
  }

  /**
   * フォークして、できた作品をエディタで開く。失敗なら理由を返す (範囲の外として
   * 断られたときは今の範囲も持つ — ダイアログが選択肢を組み直す)。
   *
   * 利用規約への同意が要ると断られたら、同意を尋ねてから一度だけやり直す (#290)。
   * 同意のダイアログは派生の確認の上に重ねて出る。
   */
  async #fork(license: License | null | undefined): Promise<ForkError | null> {
    return retryAfterTerms(
      () => this.#tryFork(license),
      (error) => error?.termsVersion ?? null,
      confirmTerms
    );
  }

  /** フォークを 1 度試す。成功なら null (もう移り始めている)、失敗なら理由。 */
  async #tryFork(
    license: License | null | undefined
  ): Promise<ForkError | null> {
    try {
      const id = await forkSketch(this.#sketchId, license);
      /*
       * 行き先は作品ページではなくエディタ。
       *
       * フォークの次にやることは編集で、作品ページへ送ると `publishRevision` が
       * 落ちていたときに「まだ保存されていません」だけが見える (中身は Gist にある)。
       */
      window.location.href = editorPath(id);
      return null;
    } catch (error) {
      if (error instanceof ForkError) return error;
      throw error;
    }
  }
}
