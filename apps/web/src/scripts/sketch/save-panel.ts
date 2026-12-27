/**
 * 保存の導線 (Phase 2-3)。
 *
 * **何も尋ねない** (#87 の段階 5)。押せばその場で保存される。エディタは大勢の前へ
 * 投影されながら書かれる場所でもあるので、保存のたびに画面いっぱいの尋ねるダイアログが
 * 出るのは邪魔でしかない。
 *
 * 公開範囲は**設定で 1 度決める** (`settings/definitions.ts` の `defaultVisibility`)。
 * 作った後は帯の「共有」から変えられる (#165。Gist は常に secret で作り、公開範囲は
 * p5stage 側だけで持つ)。作るたびに聞く理由は無い — 決め方は
 * 「作るたびに選ぶ」ではなく「自分の既定を持つ」で足りる。決めた通りに作られたことは
 * 初回の保存でトーストが言う (edit.astro)。
 *
 * 中央のタイトルの隣に、保存先の Gist の短い版とクラウドの状態をまとめる。
 *
 * - 上向き矢印の雲 … 保存できる
 * - チェック付きの雲 … 保存済み
 * - 橙のドット … 前の版から未保存の変更がある
 * - 明滅 … 送っている最中
 * - 赤 … 保存できなかった。**次の保存まで消えない** (段階 5 でトーストに載せ
 *   なかったのはこのため — 打鍵で消えると、保存できていないまま書き続ける)
 *
 * **Gist への同期は、作者の操作が要るときだけここが言う** (#1041 / #1188)。待てば届く間は
 * 何も言わない。「ログインし直す案内」と「止めた理由とできること」は保存の状態の後に文言で続ける。
 * 止まったときだけは、再開する画面への入口をエディタの帯に出す (#1219)。
 *
 * **下書きの退避もここが言う** (ADR 0099 決定 6)。下書きの印を帯に別に置いていた頃は、
 * 保存の状態と同じことを 2 か所で言っていた。端末へ退避した時刻はボタンの説明
 * (`aria-describedby`) とホバーの文面に入れ、色とドットは保存の状態のまま。下書きが
 * 書けないことは今どおり警告アイコンが示す (scripts/ui/warning-indicator.ts)。
 */

import { savingMessages } from "../../lib/i18n/saving";
import { pageLocale } from "../ui/page-locale";
import { storageNotice, storageEnvironment } from "./storage-notice";
import { frameDialog } from "../ui/dialog-frame";
import "../../styles/save-panel.css";

import { formatSavedAt } from "../ui/format-saved-at";
import { makeToolbarButton, setToolbarButtonIcon } from "../ui/toolbar-button";

import type { SyncView } from "./save-sync";
import type { SaveState, SketchMeta } from "./sketch-saver";

const t = savingMessages(pageLocale());

/** 送るのを止めた理由の文言 (#1041)。サーバーの `SyncStop` と揃える。 */
const SYNC_STOP_REASONS: Readonly<Record<string, string>> = {
  diverged: t.stopDiverged,
  branch: t.stopBranch,
  missing_copy: t.stopMissingCopy,
  mismatch: t.stopMismatch,
  rejected: t.stopRejected,
  gone: t.stopGone,
};

/** 作者が確かめて再開できる止まり方か。Gist が消えた (`gone`) 作品は凍結の帯が受け持つ。 */
export function isResumable(sync: SyncView | null): boolean {
  return sync !== null && sync.stopped !== null && sync.stopped !== "gone";
}

/**
 * Gist へ後から送る作品の同期について、作者に言うこと。無ければ null (#1041 / #1188)。
 *
 * **待てば届く間は何も言わない** (#908 の案 C)。版は p5stage が受け取った時点で保存済みで、
 * 届くまでの間も一時的な失敗のやり直しも、作者のすることは無い。言うのは作者の操作が要るときだけ:
 * トークンを断られた (ログインし直す) > 送るのを止めた (理由と、いまできること)。止めた理由は、
 * 後の版のサーバーが足した知らない値でも、止めたことだけは言う (ADR 0158)。
 */
export function describeSync(sync: SyncView | null): string | null {
  if (sync === null) return null;
  if (sync.signedOut && sync.pending > 0) {
    return t.syncSignedOut;
  }
  if (sync.stopped === null) return null;
  const reason = SYNC_STOP_REASONS[sync.stopped];
  const head =
    reason === undefined ? t.syncStopped : t.syncStoppedBecause(reason);
  // Gist が消えたときは送り先が無いので再開できない。ほかはエディタの帯のボタンから、確かめて
  // 再開する画面へ行ける (#1219)。
  return t.sentences(head, isResumable(sync) ? t.syncResumable : t.syncGone);
}

/**
 * 保存の状態の文面 (読み上げの `status` に流す)。
 *
 * 最後の実行を自動保存から外したら (#959)、状態の後にそのことを続ける。外した実行は
 * 送らないので、状態 (未保存の変更がある・前の実行を保存中・保存できた) はそのまま
 * 正しく、それだけでは「今動かした中身がなぜ保存されないか」が分からない。
 *
 * Gist へ後から送る作品で、同期に作者の操作が要るときは、さらにその案内を続ける (#1041 / #1188)。
 */
export function describeSaveState(state: SaveState): string {
  const base = describeStatus(state);
  switch (state.status) {
    case "dirty":
    case "saving":
    case "saved":
      return t.sentences(
        ...[
          base,
          state.skippedRun === null ? null : t.skippedSyntaxError,
          describeSync(state.sync),
        ].filter((part) => part !== null)
      );
    default:
      // 未保存 (自動保存しない)・失敗 (理由を優先する)・凍結 (保存しない) では言わない。
      return base;
  }
}

function describeStatus(state: SaveState): string {
  switch (state.status) {
    case "unsaved":
      return t.unsaved;
    case "dirty":
      return t.unsavedChanges;
    case "saving":
      return t.saving;
    case "saved":
      return state.savedAt === null
        ? t.saved
        : t.savedAt(formatSavedAt(state.savedAt));
    case "error":
      return state.message ?? t.saveFailed;
    case "frozen":
      return t.frozenStatus;
  }
}

/**
 * 下書きの退避の文面。退避していなければ null。
 *
 * 下書きは保存できていない変更だけを表す (保存が通ると消える) ので、出るのは未保存の
 * 変更がある間だけになる。
 */
export function describeDraft(draftSavedAt: number | null): string | null {
  return draftSavedAt === null ? null : t.draftAt(formatSavedAt(draftSavedAt));
}

/**
 * 保存のボタンのホバーの文面。名前 (「保存」) の後に、保存の状態と下書きの退避を続ける。
 * 読み上げは名前と説明 (`aria-describedby`) を別に読むので、ここはマウスの人のためのもの。
 */
export function saveButtonTitle(
  state: SaveState,
  draftSavedAt: number | null
): string {
  const draft = describeDraft(draftSavedAt);
  return [t.save, describeSaveState(state), draft]
    .filter((part) => part !== null)
    .join(" — ");
}

export interface SavePanelOptions {
  /**
   * 保存が押された。初回だけ公開範囲が付く (2 回目以降は null)。
   *
   * タイトルはここで尋ねない。名前は作品情報の名前欄が常時持っている (#41 の 3) ので、
   * 保存のたびに聞き直すと同じことを 2 か所で決めることになる。
   */
  onSave(visibility: SketchMeta["visibility"] | null): void;
  /**
   * 初回に作るときの公開範囲 (#87 の段階 5)。
   *
   * 押した時点の設定を引く。設定はドロワーでいつでも変えられるので、作った時の
   * 値を覚え込まない。
   */
  getVisibility(): SketchMeta["visibility"];
}

export class SavePanel {
  readonly #host: HTMLElement;
  readonly #onSave: SavePanelOptions["onSave"];
  readonly #button: HTMLButtonElement;
  readonly #status: HTMLElement;
  readonly #revision = document.createElement("span");
  readonly #draft: HTMLElement;
  readonly #getVisibility: SavePanelOptions["getVisibility"];
  #state: SaveState | null = null;
  #draftSavedAt: number | null = null;

  constructor(host: HTMLElement, options: SavePanelOptions) {
    this.#host = host;
    this.#onSave = options.onSave;
    this.#getVisibility = options.getVisibility;
    this.#host.classList.add("save-panel");

    this.#button = makeToolbarButton({
      id: "save",
      icon: "cloudUpload",
      label: t.save,
      onClick: () => this.save(),
    });
    this.#button.classList.add("save-btn");
    this.#revision.id = "save-revision";
    this.#button.appendChild(this.#revision);

    // 状態は保存アイコンの色とドットが持つが、**色もドットも読み上げられない**。
    // 支援技術へは文字で伝える (画面から消すのは見た目の話で、これごと消すと
    // 保存できていないことに気付けなくなる)。
    //
    // ボタンの**名前**ではなく**説明**として渡すのがここの要点。名前に混ぜると
    // 「保存」を押すつもりでホバーするたび状態まで読まされ、`保存 (保存しました
    // (8/14 18:03))` のような入れ子になる。読み上げは「保存 ボタン、未保存の
    // 変更があります」と続けて読む。
    this.#status = document.createElement("span");
    this.#status.className = "save-status-sr";
    this.#status.id = "save-status";
    this.#status.setAttribute("role", "status");
    // 下書きの退避は説明の 2 つ目。**読み上げの `status` には載せない** — 打鍵のたびに
    // 書き直されるので、載せると書いている間ずっと読み上げが割り込む。
    this.#draft = document.createElement("span");
    this.#draft.className = "save-status-sr";
    this.#draft.id = "save-draft";
    this.#button.setAttribute(
      "aria-describedby",
      `${this.#status.id} ${this.#draft.id} ${this.#revision.id}`
    );

    // 保存を遮らず、タッチ操作でも保存前後に読み返せるようにする。
    const destination = document.createElement("button");
    destination.type = "button";
    destination.className = "save-destination";
    destination.textContent =
      storageEnvironment(location.origin, pageLocale()) + " · Gist";
    destination.title = t.storage;
    destination.setAttribute("aria-haspopup", "dialog");
    const dialog = document.createElement("dialog");
    dialog.className = "account-consent";
    dialog.setAttribute("aria-labelledby", "save-destination-title");
    const heading = document.createElement("h2");
    heading.id = "save-destination-title";
    heading.textContent = t.storageOf(destination.textContent);
    dialog.appendChild(heading);
    for (const paragraph of storageNotice()) dialog.appendChild(paragraph);
    const close = document.createElement("button");
    close.type = "button";
    close.className = "button";
    close.textContent = t.close;
    close.addEventListener("click", () => dialog.close());
    dialog.appendChild(close);
    frameDialog(dialog);
    destination.addEventListener("click", () => dialog.showModal());

    // Gist へは帯の「情報」(ADR 0110 決定 3) から、作品ページへは帯の「共有」(別の窓で見る・URL を
    // コピー) と出口から行く (ADR 0110 決定 2 / ADR 0099 決定 2)。
    for (const node of [
      this.#status,
      this.#draft,
      this.#button,
      destination,
      dialog,
    ]) {
      this.#host.appendChild(node);
    }
  }

  /** 状態を描き直す。 */
  render(state: SaveState): void {
    if (this.#state?.status !== state.status) {
      setToolbarButtonIcon(
        this.#button,
        state.status === "saved" ? "cloudCheck" : "cloudUpload"
      );
    }
    this.#state = state;
    const revision = state.gist?.revision.slice(0, 7);
    const label = {
      saved: revision ?? t.saved,
      dirty: revision ? t.unsavedMark(revision) : t.unsaved,
      unsaved: t.unsaved,
      saving: revision ? t.savingMark(revision) : t.savingLabel,
      error: revision ? t.failedMark(revision) : t.failedLabel,
      frozen: t.frozenLabel,
    }[state.status];
    this.#revision.textContent = label;
    const status = document.getElementById("inspect-status");
    if (status) status.textContent = state.status === "saved" ? "" : label;
    // 見た目 (色とドット) は CSS が属性から決める。E2E も意匠ではなくこちらを見る。
    this.#button.dataset.saveStatus = state.status;
    // 最後の実行を自動保存から外した理由 (#959)。E2E もここを見る。
    if (state.skippedRun === null) delete this.#button.dataset.skippedRun;
    else this.#button.dataset.skippedRun = state.skippedRun;
    // **Gist に載っているかどうかは status とは別の軸** (#87 の段階 4)。未保存の変更が
    // あっても前の版は載っているし、凍結した作品はもう載っていない (ADR 0026)。
    this.#button.dataset.gist = state.gist === null ? "none" : "present";
    // 名前は「保存」のまま動かさない。状態は `aria-describedby` の先が持つ。
    this.#status.textContent = describeSaveState(state);
    this.#paintDraft();
    // 凍結した作品は押しても何も起きない。押せる形のまま置くと「保存できる」と読める。
    this.#button.disabled =
      state.status === "saving" || state.status === "frozen";
  }

  /**
   * 下書きを端末に退避した時刻 (ADR 0099 決定 6)。`null` で「退避していない」(保存が通って
   * 下書きが消えた・まだ書いていない)。
   */
  setDraftSavedAt(savedAt: number | null): void {
    this.#draftSavedAt = savedAt;
    this.#paintDraft();
  }

  #paintDraft(): void {
    const savedAt = this.#draftSavedAt;
    this.#draft.textContent = describeDraft(savedAt) ?? "";
    // 時刻そのものは文面を経由せずに読めるようにしておく (E2E はこちらを見る)。
    if (savedAt === null) delete this.#button.dataset.draftSavedAt;
    else this.#button.dataset.draftSavedAt = String(savedAt);
    // ホバーの文面。状態がまだ無い (描く前) うちは名前だけ。
    this.#button.title =
      this.#state === null ? t.save : saveButtonTitle(this.#state, savedAt);
  }

  /**
   * ⌘/Ctrl + S (#1296)。ボタンを押したのと同じにするため、ボタンを押す。保存中・凍結中で
   * 押せない間は何も起きない。
   */
  press(): void {
    this.#button.click();
  }

  /**
   * 押されたら保存する。**尋ねない** (#87 の段階 5)。
   *
   * 初回だけは器を作る値 (名前と公開範囲) が要る。名前は作品情報の名前欄が、
   * 公開範囲は設定が、それぞれ押す前から持っているので、ここで聞き直すものは何も
   * 残らない。
   */
  /** 保存する。ボタンを押したときと、保存前の「共有」の案内から (#711)。 */
  save(): void {
    // 2 回目からは公開範囲も要らない (変えるのは「共有」の役 — #711)。
    if (this.#state !== null && this.#state.sketchId !== null) {
      this.#onSave(null);
      return;
    }
    this.#onSave(this.#getVisibility());
  }
}
