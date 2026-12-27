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

function formatTime(at: number): string {
  return new Date(at).toLocaleTimeString(
    pageLocale() === "en" ? "en-US" : "ja-JP",
    { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }
  );
}

function failureText(failure: SaveFailure): string {
  switch (failure.kind) {
    case "offline":
      return t.offline;
    case "server":
      return t.server;
    case "limited":
      return t.limited(formatTime(failure.until));
    case "loggedOut":
      return t.loggedOut;
    case "rejected":
      return failure.message === null
        ? t.rejected
        : t.rejectedBecause(failure.message);
  }
}

/** 見える言葉。 */
export function describeSaveState(state: SaveState, fresh: boolean): string {
  switch (state.status) {
    case "saved":
      if (fresh) return t.saved;
      return state.at === null
        ? t.allSaved
        : t.savedAt(formatSavedAt(state.at));
    case "dirty":
      return state.invalid ? t.unsavedInvalid : t.unsaved;
    case "saving":
      return state.slow ? t.savingSlow : t.saving;
    case "failed":
      return failureText(state.failure);
  }
}

function part(className: string): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = className;
  return span;
}

/** `root` の中に表示を組み立て、状態を描く関数を返す。 */
export function mountSaveState(
  root: HTMLElement,
  onRetry: () => void
): (state: SaveState) => void {
  root.classList.add("save-state");
  const mark = part("save-state-mark");
  const text = part("save-state-text");
  const action = part("save-state-action");
  const live = part("save-state-live");
  live.setAttribute("role", "status");
  root.replaceChildren();
  for (const node of [mark, text, action, live]) root.appendChild(node);

  let savedAt: number | null = null;
  let savingSince: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const later = (task: () => void, wait: number): void => {
    timer = setTimeout(() => {
      timer = null;
      task();
    }, wait);
  };

  const draw = (state: SaveState, fresh: boolean): void => {
    const words = describeSaveState(state, fresh);
    root.dataset.saveState = state.status;
    root.toggleAttribute("data-fresh", fresh);
    mark.innerHTML =
      state.status === "saved"
        ? ICONS.check
        : state.status === "failed"
          ? ICONS.alert
          : "";
    text.textContent = words;
    action.replaceChildren();
    const control = state.status === "failed" ? remedy(state.failure) : null;
    if (control !== null) action.appendChild(control);
    const invalid = state.status === "dirty" && state.invalid;
    if (fresh || invalid || state.status === "failed") {
      if (live.textContent !== words) live.textContent = words;
    } else if (state.status !== "saved") {
      // 次に同じ「保存しました」が来ても、変化として読まれるように空にしておく。
      live.textContent = "";
    }
  };

  const remedy = (failure: SaveFailure): HTMLElement | null => {
    if (failure.kind === "limited") return null;
    if (failure.kind === "rejected" && failure.final) return null;
    if (failure.kind === "loggedOut") {
      // 書きかけが残るよう、別のタブで。戻ってきたら保存し直す (`startAutoSave`)。
      const link = document.createElement("a");
      link.href = buildLoginHref(location.pathname + location.search);
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = t.logInAgain;
      return link;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = t.retry;
    button.addEventListener("click", onRetry);
    return button;
  };

  const render = (state: SaveState): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (state.status === "saving") {
      savingSince ??= Date.now();
      draw(state, false);
      return;
    }
    const left =
      savingSince === null ? 0 : savingSince + MIN_SAVING_MS - Date.now();
    if (state.status !== "dirty" && left > 0) {
      later(() => render(state), left);
      return;
    }
    savingSince = null;
    const fresh =
      state.status === "saved" && state.at !== null && state.at !== savedAt;
    if (state.status === "saved") savedAt = state.at;
    draw(state, fresh);
    if (fresh) later(() => draw(state, false), FRESH_MS);
  };
  render({ status: "saved", at: null });
  return render;
}

/**
 * 自動保存を始める。`root` は状態を出す所。
 *
 * つながった・画面に戻ってきたら、待っている分をやり直す。画面を離れるときは先に送り、
 * それでも残るものがあればブラウザの確認を出す。
 */
export function startAutoSave(
  root: HTMLElement,
  collect: () => Collected
): AutoSaver {
  const confirmLeave = (event: BeforeUnloadEvent): void => {
    if (saver.leave()) event.preventDefault();
  };
  const render = mountSaveState(root, () => saver.retry());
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
    },
  });
  const wake = (): void => saver.wake();
  window.addEventListener("online", wake);
  window.addEventListener("focus", wake);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") saver.leave();
    else wake();
  });
  return saver;
}
