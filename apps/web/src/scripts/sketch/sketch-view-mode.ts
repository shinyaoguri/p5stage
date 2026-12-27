/**
 * 作品ページの表示モード (#321 / ADR 0052 → #466 / ADR 0079 → #633 / ADR 0099 決定 4 →
 * #1181 / ADR 1181)。
 *
 * 「コード」(出す / 隠す) と「分ける」の 2 つのボタン。部品はエディタと同じ
 * `ViewToggle` で、上端の帯に置く。キーも同じ (⌘/Ctrl + `\` / ⌘/Ctrl + Shift + `\`)。
 *
 * - 毎回**コードを隠して**始める (作品だけ)。前に出していたかは覚えない — 再訪でも別の作品でも、
 *   閲覧者が自分で出す。SSR は既定で描き (共有キャッシュに載る HTML を閲覧者ごとに変えない)、
 *   コードを出す `?view=` の指定があるときだけ、ここで見え方が変わる。配置は CSS だけで変わり、
 *   実行 iframe は付け替えない
 * - 覚えるのは並べ方だけ (この端末の `localStorage`)。隠して出し直しても、別の作品で出しても、
 *   前の並べ方になる。エディタの設定 `layout` (IndexedDB) とは共有しない — 書く場所と
 *   見る場所で、欲しい形が違う
 * - URL に有効な `?view=` があるときだけ、切り替えた値をそこへ書く (再読み込みで見ている形が
 *   保たれ、そのまま共有できる)。無いとき・正しくない値のときは触らない
 * - 研究用の統計 (#826) へは、切り替えを組み立てたこと (コードを開ける表示) と、閲覧者が
 *   ボタン・メニュー・キーでコードを出した・隠したことだけを知らせる。`?view=` の指定で
 *   最初から出ているのは操作ではないので知らせない
 */

import { shortcutAction } from "@p5stage/shared";

import {
  OBSOLETE_SKETCH_VIEW_MODE_STORAGE_KEY,
  SKETCH_VIEW_ARRANGEMENT_STORAGE_KEY,
  SKETCH_VIEW_MODE_PARAM,
  resolveSketchCodeView,
  sketchViewModeFromUrl,
  sketchViewModeOf,
  toggleCode,
  toggleSplit,
  type CodeView,
  type SketchViewMode,
} from "../../lib/sketches/view-mode";
import { ViewToggle } from "../ui/view-toggle";

/** 覚えた値を読む。使えない環境 (保存を断っている等) では無いものとして扱う。 */
function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // 覚えられないだけで、今の表示は変わる。
  }
}

function removeStored(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // 消せないだけで、読まないので表示は変わらない。
  }
}

/** 覚えた並べ方。まだ選んでいなければ null。 */
export function storedArrangement(): string | null {
  return readStored(SKETCH_VIEW_ARRANGEMENT_STORAGE_KEY);
}

/** 並べ方を覚える (コードを出しているかは覚えない)。 */
export function rememberArrangement(view: CodeView): void {
  writeStored(
    SKETCH_VIEW_ARRANGEMENT_STORAGE_KEY,
    view.split ? "split" : "overlay"
  );
}

/** URL に有効な `?view=` があるときだけ、今の値へ書き換える。 */
function syncUrl(mode: SketchViewMode): void {
  const url = new URL(window.location.href);
  if (sketchViewModeFromUrl(url.search) === null) return;
  url.searchParams.set(SKETCH_VIEW_MODE_PARAM, mode);
  window.history.replaceState(window.history.state, "", url);
}

/** 研究用の統計 (#826) への知らせ。 */
export interface SketchViewModeHooks {
  /** 切り替えを組み立てた (コードを開ける表示になった)。 */
  onCodeAvailable?(): void;
  /** 閲覧者が明示的に、隠していたコードを出した。 */
  onCodeOpened?(): void;
  /** 閲覧者が明示的に、出ていたコードを隠した。 */
  onCodeClosed?(): void;
}

/**
 * 表示モードを当て、切り替えを組み立てる。置き場 (`#sketch-view-mode`) が無い
 * ページ (実行領域を出せない作品) では何もしない。
 */
export function mountSketchViewMode(
  root: HTMLElement,
  hooks: SketchViewModeHooks = {}
): void {
  const host = root.querySelector<HTMLElement>("#sketch-view-mode");
  if (host === null) return;

  removeStored(OBSOLETE_SKETCH_VIEW_MODE_STORAGE_KEY);
  const initial = resolveSketchCodeView(
    window.location.search,
    storedArrangement()
  );
  root.dataset.view = sketchViewModeOf(initial);

  // 呼ぶのはボタン・メニュー・キーの明示操作だけ (最初の当て方はここを通らない)。
  const select = (view: CodeView) => {
    if (view.code && !control.value.code) hooks.onCodeOpened?.();
    if (!view.code && control.value.code) hooks.onCodeClosed?.();
    const mode = sketchViewModeOf(view);
    control.value = view;
    root.dataset.view = mode;
    rememberArrangement(view);
    syncUrl(mode);
  };

  const control = new ViewToggle(host, { value: initial, onChange: select });
  hooks.onCodeAvailable?.();

  listenViewKeys(window, () => control.value, select);
}

/**
 * 見え方を切り替えるキー。エディタと同じ (ADR 0099 決定 4)。作品の iframe にフォーカスがある間は
 * ここへ届かない (作品ページのランナーは中継しない) — 帯のボタンで戻せる。
 */
export function listenViewKeys(
  target: Window | HTMLElement,
  current: () => CodeView,
  select: (view: CodeView) => void
): void {
  target.addEventListener("keydown", (event) => {
    const action = shortcutAction(event as KeyboardEvent);
    if (action !== "toggle-interact" && action !== "toggle-split") return;
    event.preventDefault();
    select(
      action === "toggle-split" ? toggleSplit(current()) : toggleCode(current())
    );
  });
}
