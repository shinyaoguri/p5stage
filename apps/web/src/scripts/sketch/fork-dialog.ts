/**
 * フォーク・複製の確認 (Phase 4-3)。
 *
 * 押した瞬間に**自分の GitHub アカウントに Gist が 1 つでき、作品が 1 件増える**。
 * 作品を消す導線はまだ無いので取り消せない。何が起きるかを見せてから進む
 * (`AdoptPanel` と同じ作りで、`.app-dialog` の意匠を共有する)。
 *
 * 自分の作品からの派生だけは GitHub 上のフォークにならない (自分の Gist は自分で
 * fork できない — #44)。**そこは言葉を変える** — 「フォークした」と言いながら
 * GitHub 側にリンクが無いのは嘘になる。
 *
 * 公開範囲の断りをここに書くのは、**押した時点では選ばせないから**。作品は元の
 * 公開範囲を引き継ぐ (#165 からは作った後に変えられる)。黙って進めると「公開は
 * 明示的な選択でなければならない」(`normalizeVisibility`) が崩れる。
 *
 * **ライセンスはここで選ばせる** (#289 / ADR 0044 の決定 4)。公開範囲と違って、子が
 * 選べる範囲は親のライセンスで縛られ、黙って親に揃えると「何で出したか」を作者が
 * 知らないまま外へ出ていく。選択肢はクライアントで求める (作品ページは共有キャッシュに
 * 載るので HTML に人ごとの値を焼かない)。1 つしか無いときは理由を添えて選ばせない。
 */

import "../../styles/dialog.css";
import { frameDialog } from "../ui/dialog-frame";

import { isLicense, type License } from "../../lib/sketches/license";
import {
  forkDialogChoices,
  forkLockReason,
  LICENSE_SCOPE_NOTE,
  licenseHint,
  UNSPECIFIED_CHOICE_LABEL,
  type ForkDialogChoices,
  type ForkLicenseRefusal,
  type LicenseState,
} from "./license-change";
import { appendLicenseOptions } from "./license-select";

/** 派生できなかった理由 (`ForkError` がこの形を持つ)。 */
export interface ForkFailure {
  readonly message: string;
  /** 範囲の外として断られたときの、今選べる範囲 (#289)。それ以外は null。 */
  readonly licenseRefusal: ForkLicenseRefusal | null;
}

/**
 * フォークを実行する。選んだライセンスを受け取り、成功なら null、失敗なら理由を返す。
 *
 * ライセンスの `undefined` は「選んでいない」(選択肢が 1 つしか無い — 本文に載せず、
 * サーバの初期値に任せる)、null は「未指定のまま」の明示。
 */
export type ForkRunner = (
  license: License | null | undefined
) => Promise<ForkFailure | null>;

export interface ForkDialogOptions {
  /** 自分の作品からの派生か (GitHub 上のフォークにはならない)。 */
  readonly own: boolean;
  /** 元が公開作品か。引き継ぐ公開範囲を言うのに使う。 */
  readonly isPublic: boolean;
  /**
   * 元の作品のライセンス (#289)。未指定なら null。作品ページの HTML (`data-license`) の値で、
   * 共有キャッシュ越しに古いことがある (断られたらサーバの今の値で組み直す)。
   */
  readonly parentLicense: License | null;
  /**
   * 自分の作品のとき、元の作品の今のライセンスと変えられる範囲を引く (#289)。
   * 引けなければ null。
   *
   * 範囲は系譜をさかのぼって決まり、作品ページの HTML には載せられない (共有キャッシュに
   * 載る — 人ごとの値を焼かない)。今のライセンスも HTML より新しいので、初期値にはこちらを使う。
   */
  readonly loadOwnState?: () => Promise<LicenseState | null>;
}

/** select は文字列しか持てないので、「未指定のまま」をこの値で表す。 */
const UNSPECIFIED_VALUE = "";

export class ForkDialog {
  readonly #dialog: HTMLDialogElement;
  readonly #proceed = document.createElement("button");
  readonly #error = document.createElement("p");
  readonly #license = document.createElement("select");
  readonly #licenseHint = document.createElement("span");
  readonly #run: ForkRunner;
  readonly #options: ForkDialogOptions;
  /**
   * 元の作品のライセンスとして知っている一番新しい値。最初は HTML の値で、自分の作品なら
   * 引いた値、断られたらサーバが添えた値へ進める。
   */
  #parentLicense: License | null;
  /** 選択肢が揃ったか。自分の作品の範囲を引き終えるまでは押させない。 */
  #ready = false;
  /**
   * 選択肢を組み終えているか。失敗 (範囲を引けない・派生が断られた) の後は下ろし、
   * 次に開いたときに組み直す。
   */
  #prepared = false;
  /** 選択肢が 1 つしか無い (固定)。そのときはライセンスを送らない。 */
  #locked = false;
  #busy = false;

  constructor(run: ForkRunner, options: ForkDialogOptions) {
    this.#run = run;
    this.#options = options;
    this.#parentLicense = options.parentLicense;
    this.#dialog = this.#build(options);
    document.body.appendChild(this.#dialog);
  }

  open(): void {
    this.#setError(null);
    if (!this.#prepared) {
      this.#prepared = true;
      void this.#prepareLicense();
    }
    this.#dialog.showModal();
  }

  /**
   * ライセンスの選択肢を組む (#289 / ADR 0044 の決定 4)。
   *
   * 他人の作品なら親のライセンスだけで決まるのですぐ組める。自分の作品なら、元の作品の
   * 今の値と変えられる範囲を引いてから組む。引けなければ 5 つを並べ (範囲の外ならサーバが
   * 422 で断り、今の範囲で組み直す)、次に開いたときにもう一度引く。
   */
  async #prepareLicense(): Promise<void> {
    const { own, loadOwnState } = this.#options;
    let ownOptions: readonly License[] | null = null;
    if (own && loadOwnState !== undefined) {
      this.#ready = false;
      this.#license.disabled = true;
      this.#proceed.disabled = true;
      this.#licenseHint.textContent = "選べるライセンスを確かめています…";
      const state = await loadOwnState();
      if (state === null) {
        this.#prepared = false;
      } else {
        this.#parentLicense = state.license;
        ownOptions = state.options;
      }
    }

    this.#renderChoices(
      forkDialogChoices({
        own,
        parentLicense: this.#parentLicense,
        ownOptions,
      })
    );
  }

  #renderChoices({ choices, initial, lockReason }: ForkDialogChoices): void {
    this.#license.replaceChildren();
    // 「未指定のまま」は未指定の親から派生させるときだけ入る (`forkLicenseChoices`)。
    if (choices.includes(null)) {
      this.#license.appendChild(
        new Option(UNSPECIFIED_CHOICE_LABEL, UNSPECIFIED_VALUE)
      );
    }
    appendLicenseOptions(this.#license, choices.filter(isLicense));
    this.#license.value = initial ?? UNSPECIFIED_VALUE;
    this.#locked = lockReason !== null;
    this.#license.disabled = this.#locked || this.#busy;
    this.#licenseHint.textContent = lockReason ?? this.#hintFor(initial);
    this.#ready = true;
    this.#proceed.disabled = this.#busy;
  }

  #hintFor(license: License | null): string {
    return license === null ? "" : licenseHint(license);
  }

  /**
   * 送るライセンス。固定 (選択肢が 1 つ) なら `undefined` (送らない)、null は未指定のまま。
   *
   * 固定のときに送らないのは、組んだ選択肢が古いかもしれないから。サーバは送られなければ
   * 今の親に揃えるので、固定の中身が変わっていても行き止まりにならない。
   */
  #chosenLicense(): License | null | undefined {
    if (this.#locked) return undefined;
    const value = this.#license.value;
    return isLicense(value) ? value : null;
  }

  #setError(message: string | null): void {
    this.#error.textContent = message ?? "";
  }

  #setBusy(busy: boolean): void {
    this.#busy = busy;
    this.#proceed.disabled = busy || !this.#ready;
    this.#license.disabled = busy || this.#locked || !this.#ready;
    this.#proceed.textContent = busy ? "作成中…" : "派生させる";
  }

  /**
   * フォークを試す。
   *
   * 失敗してもダイアログは閉じない。閉じると何が起きたのか読む前に消える。
   */
  async #fork(): Promise<void> {
    // 通信の間に連打されても 2 本走らせない。**このエンドポイントは冪等ではない**ので、
    // 走らせた数だけ Gist と作品が増える。
    if (this.#busy || !this.#ready) return;

    this.#setBusy(true);
    this.#setError(null);
    let failure: ForkFailure | null;
    try {
      failure = await this.#run(this.#chosenLicense());
    } finally {
      this.#setBusy(false);
    }
    if (failure === null) {
      this.#dialog.close();
      return;
    }

    this.#setError(failure.message);
    // 失敗の後は、次に開いたときに組み直す (元の作品が変わっているかもしれない)。
    this.#prepared = false;
    const refusal = failure.licenseRefusal;
    if (refusal !== null) {
      // 範囲の外だった。サーバが添えた今の範囲で、その場で組み直す。
      this.#parentLicense = refusal.parentLicense;
      this.#prepared = true;
      this.#renderChoices({
        choices: refusal.choices,
        initial: refusal.initial,
        lockReason: forkLockReason(refusal.choices, this.#options.own),
      });
    }
  }

  #build(options: ForkDialogOptions): HTMLDialogElement {
    const dialog = document.createElement("dialog");
    dialog.className = "app-dialog";
    dialog.id = "fork-dialog";

    const heading = document.createElement("h2");
    heading.textContent = "この作品から派生させる";

    const note = document.createElement("p");
    note.className = "app-note";
    note.textContent =
      "元の作品の最新の版から、あなたの作品として新しく作ります。" +
      (options.own
        ? "GitHub には新しい Gist ができます (自分の Gist は自分でフォークできないため、GitHub 上ではフォークになりません)。派生元は p5stage 側に記録されます。"
        : "GitHub にはあなたの Gist ができ、元の Gist からのフォークとして記録されます。") +
      `公開範囲は元の作品を引き継ぎ、この作品は${options.isPublic ? "公開" : "限定公開"}になります (作った後にスケッチのメニューから変えられます)。`;

    // 派生のライセンス (#289)。選択肢は開いたときに組む (`#prepareLicense`)。
    const licenseLabel = document.createElement("label");
    licenseLabel.className = "app-field app-field-separated";
    licenseLabel.textContent = "派生のライセンス";
    this.#license.id = "fork-license-select";
    this.#license.className = "field";
    this.#license.addEventListener("change", () => {
      this.#licenseHint.textContent = this.#hintFor(
        this.#chosenLicense() ?? null
      );
    });
    this.#licenseHint.className = "app-field-hint";
    this.#licenseHint.id = "fork-license-hint";
    licenseLabel.appendChild(this.#license);
    licenseLabel.appendChild(this.#licenseHint);

    // 対象の断り (決定 2)。選ぶ画面には必ず出す。
    const licenseNote = document.createElement("p");
    licenseNote.className = "app-note";
    licenseNote.textContent = `${LICENSE_SCOPE_NOTE}作った後も作品の情報から変えられます (元の作品のライセンスが許す範囲で)。`;

    this.#error.className = "app-dialog-error";
    this.#error.setAttribute("role", "alert");
    this.#error.id = "fork-error";

    const actions = document.createElement("div");
    actions.className = "app-dialog-actions";

    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "button";
    cancel.textContent = "やめる";
    cancel.addEventListener("click", () => this.#dialog.close());

    this.#proceed.type = "button";
    this.#proceed.id = "fork-confirm";
    this.#proceed.className = "button button-primary app-dialog-proceed";
    this.#proceed.textContent = "派生させる";
    this.#proceed.addEventListener("click", () => void this.#fork());

    actions.appendChild(cancel);
    actions.appendChild(this.#proceed);

    dialog.appendChild(heading);
    dialog.appendChild(note);
    dialog.appendChild(licenseLabel);
    dialog.appendChild(licenseNote);
    dialog.appendChild(this.#error);
    dialog.appendChild(actions);
    frameDialog(dialog);
    return dialog;
  }
}
