/**
 * エディタの保存の状態と、最初の 1 回だけ押す「作品にする」(ADR 1461)。
 *
 * **「保存」ボタンは無い。** 作品になった後は、実行のたびに送る (`sketch-saver.ts`)。ここが
 * 出すのは今の状態と、保存できていないときに次に起きること・できること。⌘/Ctrl + S は、
 * 実行を待たずに今すぐ送る。
 *
 * **何も尋ねない** (#87 の段階 5)。エディタは大勢の前へ投影されながら書かれる場所でもあるので、
 * 作品にするときも画面いっぱいのダイアログは出さない。公開範囲は設定が決め
 * (`settings/definitions.ts` の `defaultVisibility`)、後から変えられる (#165)。決めた通りに
 * 作られたことは、トーストが言う (edit.astro)。
 *
 * 状態は右のパネルの見出しに、ほかの画面と同じ部品 (`autosave/save-state.ts`) で出す。パネルを
 * 閉じている間は、開くボタンに短い言葉で添える。失敗は次に保存できるまで消えない。
 *
 * **Gist への同期は、作者の操作が要るときだけ言う** (#1041 / #1188)。待てば届く間は何も言わない。
 * 止まったときの入口はエディタの帯に出す (#1219)。
 *
 * 下書きを端末に退避した時刻は、状態に乗せたときの説明が言う (ADR 0099 決定 6)。
 */

import { autosaveMessages } from "../../lib/i18n/autosave";
import { savingMessages } from "../../lib/i18n/saving";
import {
  actionButton,
  formatSaveTime,
  mountSaveView,
  type SaveViewHandle,
} from "../autosave/save-state";
import { pageLocale } from "../ui/page-locale";
import { storageNotice, storageEnvironment } from "./storage-notice";
import { frameDialog } from "../ui/dialog-frame";
import "../../styles/save-panel.css";

import { formatSavedAt } from "../ui/format-saved-at";

import type { SyncView } from "./save-sync";
import type { SaveState, SketchMeta } from "./sketch-saver";

const t = savingMessages(pageLocale());
const auto = autosaveMessages(pageLocale());

/** 「保存中」がこれより長いと、時間がかかっていると言う (`auto-saver.ts` と同じ)。 */
const SLOW_MS = 5_000;

/** パネルを閉じている間、保存した直後に「保存しました」と添えておく長さ。 */
const FRESH_MS = 2_400;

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

/** 状態に添える操作。 */
export type SaveAction = "save" | "retry" | "login" | "merge" | "terms";

export interface SaveNotice {
  readonly status: "saved" | "dirty" | "saving" | "failed";
  /** 見える言葉。印に添える一語で足りるようにする (ADR 1461 決定 11)。 */
  readonly words: string;
  /** 事情と次に起きることまで言う文。乗せたときの説明と読み上げに渡す。 */
  readonly detail: string;
  readonly action: SaveAction | null;
  readonly actionLabel?: string;
  /** 読み上げにも渡すか (失敗は、これが無くても渡す)。 */
  readonly announce?: boolean;
}

/** 状態を、見える言葉とできることにする。 */
export function describeSave(state: SaveState): SaveNotice {
  switch (state.status) {
    case "unsaved":
      return state.sketchId === null
        ? {
            status: "dirty",
            words: t.draftLabel,
            detail: t.draftDetail,
            action: null,
          }
        : {
            status: "dirty",
            words: t.unsaved,
            detail: t.notInGistDetail,
            action: "save",
            actionLabel: t.saveAsIs,
          };
    case "dirty":
      return describeDirty(state);
    case "saving":
      return {
        status: "saving",
        words: auto.saving,
        detail: auto.saving,
        action: null,
      };
    case "saved": {
      // 受け取りは済んでいるが、ログインし直すまで Gist には届かない。
      if (state.sync?.signedOut === true && state.sync.pending > 0) {
        return {
          status: "failed",
          words: t.syncLabel,
          detail: t.syncSignedOut,
          action: "login",
          actionLabel: t.logInAgain,
        };
      }
      const words =
        state.savedAt === null
          ? auto.allSaved
          : auto.savedAt(formatSavedAt(state.savedAt));
      return { status: "saved", words, detail: words, action: null };
    }
    case "error":
      return { status: "failed", ...describeError(state) };
    case "frozen":
      return {
        status: "failed",
        words: t.frozenLabel,
        detail: t.frozenStatus,
        action: null,
      };
  }
}

function describeDirty(state: SaveState): SaveNotice {
  // 構文エラーのある中身は動かないので、実行しても送らない (#959)。
  if (state.skippedRun !== null) {
    return {
      status: "dirty",
      words: t.syntaxError,
      detail: t.syntaxErrorDetail,
      action: "save",
      actionLabel: t.saveAsIs,
      announce: true,
    };
  }
  const base = { status: "dirty", words: t.unsaved } as const;
  switch (state.pending) {
    case "manual":
      return {
        ...base,
        detail: t.restoredDetail,
        action: "save",
        actionLabel: t.saveAsIs,
      };
    case "soon":
      return { ...base, detail: t.unsavedSoonDetail, action: null };
    default:
      return { ...base, detail: t.unsavedRunDetail, action: null };
  }
}

function describeError(state: SaveState): Omit<SaveNotice, "status"> {
  const reason = state.message ?? auto.failed;
  switch (state.failure) {
    case "conflict":
      return {
        words: t.conflictShort,
        detail: t.conflictDetail,
        action: "merge",
        actionLabel: t.mergeShort,
      };
    case "terms":
      return {
        words: t.unsaved,
        detail: reason,
        action: "terms",
        actionLabel: t.reviewTerms,
      };
    case "loggedOut":
      return {
        words: t.unsaved,
        detail: reason,
        action: "login",
        actionLabel: t.logInAgain,
      };
    case "limited":
      return {
        words:
          state.limitedUntil === null
            ? auto.failed
            : auto.limited(formatSaveTime(state.limitedUntil)),
        detail: reason,
        action: null,
      };
    case "offline":
    case "server": {
      const offline = state.failure === "offline";
      const words = offline ? auto.offline : auto.failed;
      const retry = { action: "retry", actionLabel: auto.retry } as const;
      // 自動で送り直すのは Gist のある作品だけ。まだ作品でなければ「作品にする」が残っている。
      if (state.gist === null) {
        return state.sketchId === null
          ? { words, detail: reason, action: null }
          : { words, detail: reason, ...retry };
      }
      const detail = offline ? auto.offlineDetail : auto.serverDetail;
      return { words, detail, ...retry };
    }
    default:
      // 直し方は理由にしか書いていないので、これだけは見える所に出す。
      return { words: reason, detail: reason, action: null };
  }
}

/** パネルを閉じている間、開くボタンに添える短い言葉。保存済みなら空。 */
export function shortSaveLabel(state: SaveState): string {
  const { status, words } = describeSave(state);
  if (status === "saved") return "";
  const reasoned = state.failure === "rejected" || state.failure === null;
  return state.status === "error" && reasoned ? auto.failed : words;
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

/** 状態に乗せたときの説明。パネルでは省いた分 (版・同期・下書き) を続ける。 */
export function saveTitle(
  state: SaveState,
  draftSavedAt: number | null
): string {
  const { detail } = describeSave(state);
  const quiet = state.status === "frozen" || state.status === "error";
  const sync = quiet ? null : describeSync(state.sync);
  return t.sentences(
    ...[
      detail,
      // ログインの切れた知らせは、状態がもう言っている。
      sync === detail ? null : sync,
      describeDraft(draftSavedAt),
    ].filter((part) => part !== null)
  );
}

export interface SavePanelOptions {
  /** 「作品にする」のボタン (「作品」のタブの、保存前の案内の中)。 */
  readonly button: HTMLButtonElement;
  /** 保存先の説明を開くボタン (同じ案内の中)。 */
  readonly about: HTMLButtonElement;
  /** パネルを閉じている間の、短い言葉の置き場。 */
  readonly brief: HTMLElement | null;
  /**
   * 今すぐ送る。初回だけ公開範囲が付く (2 回目以降は null)。
   *
   * タイトルはここで尋ねない。名前は作品情報の名前欄が常時持っている (#41 の 3)。
   */
  onSave(visibility: SketchMeta["visibility"] | null): void;
  /** ログインし直して、同じ作品へ戻る。 */
  onLogin(): void;
  /** 先に保存された版と、手元を合わせる (#664)。 */
  onMerge(): void;
  /**
   * 初回に作るときの公開範囲 (#87 の段階 5)。
   *
   * 押した時点の設定を引く。設定はドロワーでいつでも変えられるので、作った時の
   * 値を覚え込まない。
   */
  getVisibility(): SketchMeta["visibility"];
}

export class SavePanel {
  readonly #options: SavePanelOptions;
  readonly #root = document.createElement("span");
  readonly #view: SaveViewHandle;
  readonly #destination: HTMLButtonElement;
  readonly #revision = document.createElement("span");
  #state: SaveState | null = null;
  #draftSavedAt: number | null = null;
  #slow: ReturnType<typeof setTimeout> | null = null;
  #briefTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(host: HTMLElement, options: SavePanelOptions) {
    this.#options = options;
    host.classList.add("save-panel");
    this.#root.id = "save-state";
    this.#view = mountSaveView(this.#root);

    options.button.addEventListener("click", () => this.save());

    // 保存先の説明は、押したときだけ開く。作品になる前は案内の中、なった後は見出しから。
    // 見出しでは、いまの版の短い番号も一緒に出す。
    const place = storageEnvironment(location.origin, pageLocale()) + " · Gist";
    this.#destination = document.createElement("button");
    this.#destination.type = "button";
    this.#destination.className = "save-destination";
    this.#destination.title = t.storage;
    this.#destination.setAttribute("aria-haspopup", "dialog");
    this.#revision.id = "save-revision";
    const placeName = document.createElement("span");
    placeName.textContent = place;
    for (const node of [placeName, this.#revision]) {
      this.#destination.appendChild(node);
    }
    const dialog = document.createElement("dialog");
    dialog.className = "account-consent";
    dialog.setAttribute("aria-labelledby", "save-destination-title");
    const heading = document.createElement("h2");
    heading.id = "save-destination-title";
    heading.textContent = t.storageOf(place);
    dialog.appendChild(heading);
    for (const paragraph of storageNotice()) dialog.appendChild(paragraph);
    const close = document.createElement("button");
    close.type = "button";
    close.className = "button";
    close.textContent = t.close;
    close.addEventListener("click", () => dialog.close());
    dialog.appendChild(close);
    frameDialog(dialog);
    for (const opener of [this.#destination, options.about]) {
      opener.addEventListener("click", () => dialog.showModal());
    }

    // Gist へは帯の「情報」(ADR 0110 決定 3) から、作品ページへは帯の「共有」(別の窓で見る・URL を
    // コピー) と出口から行く (ADR 0110 決定 2 / ADR 0099 決定 2)。
    for (const node of [this.#root, this.#destination, dialog]) {
      host.appendChild(node);
    }
  }

  /** 状態を描き直す。 */
  render(state: SaveState): void {
    const previous = this.#state;
    this.#state = state;
    if (this.#slow !== null && state.status !== "saving") {
      clearTimeout(this.#slow);
      this.#slow = null;
    }
    if (state.status === "saving" && this.#slow === null) {
      this.#slow = setTimeout(() => {
        this.#root.title = auto.savingSlowDetail;
      }, SLOW_MS);
    }

    const notice = describeSave(state);
    this.#view.show({
      status: notice.status,
      words: notice.words,
      detail: notice.detail,
      at: state.savedAt,
      action: this.#action(notice),
      announce: notice.announce ?? false,
    });

    // 見た目は部品が持つ。E2E と、失敗の間パネルを薄めない決まり (editor-tools.css) が見る属性。
    const { dataset } = this.#root;
    dataset.saveStatus = state.status;
    if (state.skippedRun === null) delete dataset.skippedRun;
    else dataset.skippedRun = state.skippedRun;
    // **Gist に載っているかどうかは status とは別の軸** (#87 の段階 4)。未保存の変更が
    // あっても前の版は載っているし、凍結した作品はもう載っていない (ADR 0026)。
    dataset.gist = state.gist === null ? "none" : "present";

    // 言葉が要る間は、保存先の説明に場所を取らせない。
    this.#destination.hidden = notice.status !== "saved";
    this.#revision.textContent = state.gist?.revision.slice(0, 7) ?? "";
    // 送っている間にもう 1 度押しても、同じ作品を 2 つ作らない。
    this.#options.button.disabled = state.status === "saving";

    this.#renderBrief(
      shortSaveLabel(state),
      state.status === "saved" &&
        state.savedAt !== null &&
        state.savedAt !== previous?.savedAt
    );
    this.#paintTitle();
  }

  /**
   * 下書きを端末に退避した時刻 (ADR 0099 決定 6)。`null` で「退避していない」(保存が通って
   * 下書きが消えた・まだ書いていない)。
   */
  setDraftSavedAt(savedAt: number | null): void {
    this.#draftSavedAt = savedAt;
    // 時刻そのものは文面を経由せずに読めるようにしておく (E2E はこちらを見る)。
    if (savedAt === null) delete this.#root.dataset.draftSavedAt;
    else this.#root.dataset.draftSavedAt = String(savedAt);
    this.#paintTitle();
  }

  #paintTitle(): void {
    if (this.#state === null) return;
    this.#root.title = saveTitle(this.#state, this.#draftSavedAt);
  }

  #renderBrief(words: string, fresh: boolean): void {
    const { brief } = this.#options;
    if (brief === null) return;
    if (fresh) {
      this.#flashBrief();
      return;
    }
    // 保存した直後の言葉は、保存済みのまま描き直されても残す。
    if (words === "" && this.#briefTimer !== null) return;
    if (this.#briefTimer !== null) clearTimeout(this.#briefTimer);
    this.#briefTimer = null;
    brief.textContent = words;
  }

  #flashBrief(): void {
    const { brief } = this.#options;
    if (brief === null) return;
    if (this.#briefTimer !== null) clearTimeout(this.#briefTimer);
    brief.textContent = auto.saved;
    this.#briefTimer = setTimeout(() => {
      this.#briefTimer = null;
      brief.textContent =
        this.#state === null ? "" : shortSaveLabel(this.#state);
    }, FRESH_MS);
  }

  #action({ action, actionLabel }: SaveNotice): HTMLElement | null {
    if (action === null || actionLabel === undefined) return null;
    return actionButton(actionLabel, () => {
      if (action === "login") this.#options.onLogin();
      else if (action === "merge") this.#options.onMerge();
      else this.save();
    });
  }

  /**
   * ⌘/Ctrl + S (#1296)。実行を待たずに今すぐ送る。送るものが無ければ、保存できていることを
   * もう一度見せる。
   */
  press(): void {
    const state = this.#state;
    if (state === null || state.status === "frozen") return;
    // 作っている途中。もう 1 つ作らない。
    if (state.status === "saving" && state.gist === null) return;
    if (state.status === "saved") {
      this.#view.flash();
      this.#flashBrief();
      return;
    }
    this.save();
  }

  /** 今すぐ送る。「作品にする」と ⌘S と、保存前の「共有」の案内から (#711)。 */
  save(): void {
    // 2 回目からは公開範囲も要らない (変えるのは「共有」の役 — #711)。
    if (this.#state !== null && this.#state.sketchId !== null) {
      this.#options.onSave(null);
      return;
    }
    this.#options.onSave(this.#options.getVisibility());
  }
}
