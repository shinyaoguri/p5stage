/**
 * 作品ページの表示モード (#321 / ADR 0052 → #466 / ADR 0079 → #633 / ADR 0099 決定 4)。
 *
 * 「コード」(出す / 隠す) と「分ける」の 2 つのボタン。部品はエディタと同じ
 * `ViewToggle` で、上端の帯に置く。キーも同じ (⌘/Ctrl + `\` / ⌘/Ctrl + Shift + `\`)。
 *
 * - 既定は**コードを隠す** (作品だけ)。SSR は既定で描き (共有キャッシュに載る HTML を閲覧者ごとに
 *   変えない)、保存値か `?view=` の指定があるときだけ、ここで `data-view` を差し替える。
 *   配置は CSS だけで変わり、実行 iframe は付け替えない
 * - 決め方: URL の `?view=` (共有できる) → この端末で覚えた値 (`localStorage`) → 既定。
 *   エディタの設定 `layout` (IndexedDB) とは共有しない — 書く場所と見る場所で、
 *   欲しい形が違う
 * - 並べ方は出し入れと別に覚える。コードを隠して出し直すと前の並べ方に戻る
 * - 切り替えたら覚える。URL に `?view=` があるときだけ、その値も書き換える (再読み込みで
 *   見ている形が保たれ、そのまま共有できる)。無いときは足さない — 正規 URL を汚さない
 * - 研究用の統計 (#826) へは、切り替えを組み立てたこと (コードを開ける表示) と、閲覧者が
 *   ボタン・メニュー・キーでコードを隠した状態から出したことだけを知らせる。保存値や `?view=`
 *   の当て直し (表示設定の復元) は操作ではないので知らせない
 */

import { shortcutAction } from "@p5stage/shared";

import {
  SKETCH_VIEW_ARRANGEMENT_STORAGE_KEY,
  SKETCH_VIEW_MODE_PARAM,
  SKETCH_VIEW_MODE_STORAGE_KEY,
  resolveSketchCodeView,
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

/** URL に `?view=` があるときだけ、今の値へ書き換える。 */
function syncUrl(mode: SketchViewMode): void {
  const url = new URL(window.location.href);
  if (!url.searchParams.has(SKETCH_VIEW_MODE_PARAM)) return;
  url.searchParams.set(SKETCH_VIEW_MODE_PARAM, mode);
  window.history.replaceState(window.history.state, "", url);
}

/** 研究用の統計 (#826) への知らせ。 */
export interface SketchViewModeHooks {
  /** 切り替えを組み立てた (コードを開ける表示になった)。 */
  onCodeAvailable?(): void;
  /** 閲覧者が明示的に、隠していたコードを出した。 */
  onCodeOpened?(): void;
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

  const initial = resolveSketchCodeView(
    window.location.search,
    readStored(SKETCH_VIEW_MODE_STORAGE_KEY),
    readStored(SKETCH_VIEW_ARRANGEMENT_STORAGE_KEY)
  );
  root.dataset.view = sketchViewModeOf(initial);

  // 呼ぶのはボタン・メニュー・キーの明示操作だけ (最初の当て方はここを通らない)。
  const select = (view: CodeView) => {
    if (view.code && !control.value.code) hooks.onCodeOpened?.();
    const mode = sketchViewModeOf(view);
    control.value = view;
    root.dataset.view = mode;
    writeStored(SKETCH_VIEW_MODE_STORAGE_KEY, mode);
    writeStored(
      SKETCH_VIEW_ARRANGEMENT_STORAGE_KEY,
      view.split ? "split" : "overlay"
    );
    syncUrl(mode);
  };

  const control = new ViewToggle(host, { value: initial, onChange: select });
  hooks.onCodeAvailable?.();

  // キーはエディタと同じ (ADR 0099 決定 4)。作品の iframe にフォーカスがある間は
  // ここへ届かない (作品ページのランナーは中継しない) — 帯のボタンで戻せる。
  window.addEventListener("keydown", (event) => {
    const action = shortcutAction(event);
    if (action !== "toggle-interact" && action !== "toggle-split") return;
    event.preventDefault();
    select(
      action === "toggle-split"
        ? toggleSplit(control.value)
        : toggleCode(control.value)
    );
  });
}
