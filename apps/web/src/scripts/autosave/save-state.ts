/**
 * 保存の状態の表示 (#1463 / ADR 1461)。編集しているものの見出しか名前の隣に置く。
 *
 * ふだんは控えめなチェックだけで、保存した直後と、保存できていない間だけ言葉が出る。
 * 読み上げには、保存できたことと、できなかった理由だけを渡す (打つたびに「未保存」
 * 「保存中」と読むと、書いている人の邪魔になる)。
 */

import "../../styles/save-state.css";
import { autosaveMessages } from "../../lib/i18n/autosave";
import { buildLoginHref } from "../../lib/session/return-to";
import { ICONS } from "../../lib/ui/icons";
import { formatSavedAt } from "../ui/format-saved-at";
import { pageLocale } from "../ui/page-locale";

import { AutoSaver, type Collected, type SaveState } from "./auto-saver";
import type { SaveFailure } from "./save-request";

const t = autosaveMessages(pageLocale());

/** 保存した直後に「保存しました」と出しておく長さ。 */
const FRESH_MS = 2_400;

/** 「保存中」を出したら、少なくともこの間は見せる (一瞬で消えるとちらつきに見える)。 */
const MIN_SAVING_MS = 400;

export function formatSaveTime(at: number): string {
  return new Date(at).toLocaleTimeString(
    pageLocale() === "en" ? "en-US" : "ja-JP",
    { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }
  );
}

/** 見える一語と、事情まで言う文。 */
interface Wording {
  readonly words: string;
  readonly detail?: string;
}

function describeFailure(failure: SaveFailure): Wording {
  switch (failure.kind) {
    case "offline":
      return { words: t.offline, detail: t.offlineDetail };
    case "server":
      return { words: t.failed, detail: t.serverDetail };
    case "limited": {
      const time = formatSaveTime(failure.until);
      return { words: t.limited(time), detail: t.limitedDetail(time) };
    }
    case "loggedOut":
      return { words: t.unsaved, detail: t.loggedOutDetail };
    case "rejected":
      // 直し方は理由にしか書いていないので、これだけは見える所に出す。
      return failure.message === null
        ? { words: t.failed }
        : { words: failure.message, detail: t.failedBecause(failure.message) };
  }
}

/** 状態の言葉 (保存した直後の「保存しました」は `mountSaveView` が出す)。 */
function describeSaveState(state: SaveState): Wording {
  switch (state.status) {
    case "saved":
      return {
        words:
          state.at === null ? t.allSaved : t.savedAt(formatSavedAt(state.at)),
      };
    case "dirty":
      return state.invalid
        ? { words: t.unsaved, detail: t.unsavedInvalidDetail }
        : { words: t.unsaved };
    case "saving":
      return state.slow
        ? { words: t.saving, detail: t.savingSlowDetail }
        : { words: t.saving };
    case "failed":
      return describeFailure(state.failure);
  }
}

function part(className: string): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = className;
  return span;
}

/** 表示に出すもの。 */
export interface SaveView {
  readonly status: "saved" | "dirty" | "saving" | "failed";
  /** 見える言葉。印に添える一語で足りるようにする。 */
  readonly words: string;
  /** 事情と次に起きることまで言う文。読み上げに渡す。無ければ `words`。 */
  readonly detail?: string;
  /** 保存できた時刻。前に出したものと違えば、保存した直後として言葉を出す。 */
  readonly at?: number | null;
  /** できること (「再試行」など)。無ければ null。 */
  readonly action?: HTMLElement | null;
  /** 失敗のほかに、読み上げにも渡すか。 */
  readonly announce?: boolean;
}

export interface SaveViewHandle {
  show(view: SaveView): void;
  /** 保存済みのまま、もう一度「保存しました」と出す。 */
  flash(): void;
}

/** 下線の文字で出す、状態に添えるボタン。 */
export function actionButton(
  label: string,
  onClick: () => void
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.addEventListener("click", onClick);
  return button;
}

/** `root` の中に表示を組み立てる。言葉は呼び出し側が決める。 */
export function mountSaveView(root: HTMLElement): SaveViewHandle {
  root.classList.add("save-state");
  const mark = part("save-state-mark");
  const text = part("save-state-text");
  const action = part("save-state-action");
  const live = part("save-state-live");
  live.setAttribute("role", "status");
  // 言葉と操作は 1 続きの文として折り返す。印だけが前の行に残らないよう、分けて置く。
  const body = part("save-state-body");
  for (const node of [text, action]) body.appendChild(node);
  root.replaceChildren();
  for (const node of [mark, body, live]) root.appendChild(node);

  let current: SaveView | null = null;
  let savedAt: number | null = null;
  let savingSince: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const stop = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const later = (task: () => void, wait: number): void => {
    timer = setTimeout(() => {
      timer = null;
      task();
    }, wait);
  };

  const draw = (view: SaveView, fresh: boolean): void => {
    const words = fresh ? t.saved : view.words;
    root.dataset.saveState = view.status;
    root.toggleAttribute("data-fresh", fresh);
    mark.innerHTML =
      view.status === "saved"
        ? ICONS.check
        : view.status === "failed"
          ? ICONS.alert
          : "";
    text.textContent = words;
    action.replaceChildren();
    if (view.action != null) action.appendChild(view.action);
    if (fresh || view.announce === true || view.status === "failed") {
      const spoken = fresh ? words : (view.detail ?? words);
      if (live.textContent !== spoken) live.textContent = spoken;
    } else if (view.status !== "saved") {
      // 次に同じ「保存しました」が来ても、変化として読まれるように空にしておく。
      live.textContent = "";
    }
  };

  const drawFresh = (view: SaveView): void => {
    draw(view, true);
    later(() => draw(view, false), FRESH_MS);
  };

  const show = (view: SaveView): void => {
    stop();
    current = view;
    if (view.status === "saving") {
      savingSince ??= Date.now();
      draw(view, false);
      return;
    }
    const left =
      savingSince === null ? 0 : savingSince + MIN_SAVING_MS - Date.now();
    if (view.status !== "dirty" && left > 0) {
      later(() => show(view), left);
      return;
    }
    savingSince = null;
    const at = view.at ?? null;
    const fresh = view.status === "saved" && at !== null && at !== savedAt;
    if (view.status === "saved") savedAt = at;
    if (fresh) drawFresh(view);
    else draw(view, false);
  };

  return {
    show,
    flash: () => {
      if (current?.status !== "saved") return;
      stop();
      live.textContent = "";
      drawFresh(current);
    },
  };
}

/** できないことに添える、次の操作。 */
function remedy(
  failure: SaveFailure,
  onRetry: () => void,
  loginHref?: string
): HTMLElement | null {
  if (failure.kind === "limited") return null;
  if (failure.kind === "rejected" && failure.final) return null;
  if (failure.kind === "loggedOut") {
    // 書きかけが残るよう、別のタブで。戻ってきたら保存し直す (`startAutoSave`)。
    const link = document.createElement("a");
    link.href =
      loginHref ?? buildLoginHref(location.pathname + location.search);
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = t.logInAgain;
    return link;
  }
  return actionButton(t.retry, onRetry);
}

/** `root` の中に表示を組み立て、`AutoSaver` の状態を描く関数を返す。 */
export function mountSaveState(
  root: HTMLElement,
  onRetry: () => void,
  options: Pick<AutoSaveOptions, "loginHref" | "remedy"> = {}
): (state: SaveState) => void {
  const view = mountSaveView(root);
  const actionFor = (failure: SaveFailure): HTMLElement | null => {
    const own = options.remedy?.(failure);
    return own === undefined
      ? remedy(failure, onRetry, options.loginHref)
      : own;
  };
  let shown = "";
  const render = (state: SaveState): void => {
    // 同じ失敗が続く間は、押しかけているボタンを作り直さない。
    const next = JSON.stringify(state);
    if (state.status === "failed" && next === shown) return;
    shown = next;
    const wording = describeSaveState(state);
    root.title = wording.detail ?? "";
    view.show({
      status: state.status,
      ...wording,
      at: state.status === "saved" ? state.at : null,
      action: state.status === "failed" ? actionFor(state.failure) : null,
      announce: state.status === "dirty" && state.invalid,
    });
  };
  render({ status: "saved", at: null });
  return render;
}

export interface AutoSaveOptions {
  /** 止めると、見張るのをやめる (使い捨てのダイアログ用)。 */
  readonly signal?: AbortSignal;
  /** ログインし直す先。本体と別のオリジンの画面 (Cast) が渡す。 */
  readonly loginHref?: string;
  /** 失敗に添える、画面ごとの操作。undefined なら、いつもの操作にする。 */
  readonly remedy?: (failure: SaveFailure) => HTMLElement | null | undefined;
  /** 状態が変わるたびに、表示を直した後で呼ぶ。 */
  readonly onState?: (state: SaveState) => void;
}

/**
 * 自動保存を始める。`root` は状態を出す所。
 *
 * つながった・画面に戻ってきたら、待っている分をやり直す。画面を離れるときは先に送り、
 * それでも残るものがあればブラウザの確認を出す。
 */
export function startAutoSave(
  root: HTMLElement,
  collect: () => Collected,
  options: AutoSaveOptions = {}
): AutoSaver {
  const confirmLeave = (event: BeforeUnloadEvent): void => {
    if (saver.leave()) event.preventDefault();
  };
  const { signal, onState } = options;
  const render = mountSaveState(root, () => saver.retry(), options);
  const saver = new AutoSaver({
    collect,
    onState: (state) => {
      render(state);
      // 要る間だけ登録する。登録したままだと、ページが bfcache に入れない。
      if (state.status === "saved") {
        window.removeEventListener("beforeunload", confirmLeave);
      } else {
        window.addEventListener("beforeunload", confirmLeave);
      }
      onState?.(state);
    },
  });
  const wake = (): void => saver.wake();
  window.addEventListener("online", wake, { signal });
  window.addEventListener("focus", wake, { signal });
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.visibilityState === "hidden") saver.leave();
      else wake();
    },
    { signal }
  );
  signal?.addEventListener("abort", () => {
    saver.stop();
  });
  return saver;
}
