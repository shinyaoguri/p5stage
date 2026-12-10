/**
 * 作品ページの表示モード (#321 / ADR 0052 → #466 / ADR 0079)。
 *
 * 作品 / 重ね / 分ける の 3 択。切り替えの部品はエディタの表示モード (#312) と同じ
 * `SegmentedSwitch` で、上端の帯に置く。
 *
 * - 既定は**作品** (コードを出さない)。SSR は既定で描き (共有キャッシュに載る HTML を閲覧者ごとに
 *   変えない)、保存値か `?view=` の指定があるときだけ、ここで `data-view` を差し替える。
 *   配置は CSS だけで変わり、実行 iframe は付け替えない
 * - 決め方: URL の `?view=` (共有できる) → この端末で覚えた値 (`localStorage`) → 既定。
 *   エディタの設定 `layout` (IndexedDB) とは共有しない — 書く場所と見る場所で、
 *   欲しい形が違う
 * - 切り替えたら覚える。URL に `?view=` があるときだけ、その値も書き換える (再読み込みで
 *   見ている形が保たれ、そのまま共有できる)。無いときは足さない — 正規 URL を汚さない
 */

import {
  SKETCH_VIEW_MODE_PARAM,
  SKETCH_VIEW_MODE_STORAGE_KEY,
  resolveSketchViewMode,
  type SketchViewMode,
} from "../../lib/sketches/view-mode";
import { SegmentedSwitch } from "../ui/segmented-switch";

/** 覚えた値を読む。使えない環境 (保存を断っている等) では無いものとして扱う。 */
function readStored(): string | null {
  try {
    return window.localStorage.getItem(SKETCH_VIEW_MODE_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStored(mode: SketchViewMode): void {
  try {
    window.localStorage.setItem(SKETCH_VIEW_MODE_STORAGE_KEY, mode);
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

/**
 * 表示モードを当て、切り替えを組み立てる。置き場 (`#sketch-view-mode`) が無い
 * ページ (実行領域を出せない作品) では何もしない。
 */
export function mountSketchViewMode(root: HTMLElement): void {
  const host = root.querySelector<HTMLElement>("#sketch-view-mode");
  if (host === null) return;

  const apply = (mode: SketchViewMode) => {
    root.dataset.view = mode;
  };

  const initial = resolveSketchViewMode(window.location.search, readStored());
  apply(initial);

  const control = new SegmentedSwitch<SketchViewMode>(host, {
    label: "表示モード",
    value: initial,
    options: [
      {
        value: "work",
        id: "view-work",
        icon: "pointer",
        label: "作品だけを見る",
      },
      {
        value: "overlay",
        id: "view-overlay",
        icon: "code",
        label: "コードを作品に重ねて読む",
      },
      {
        value: "split",
        id: "view-split",
        icon: "split",
        label: "コードとスケッチを分けて並べる",
      },
    ],
    onSelect: (mode) => {
      control.value = mode;
      apply(mode);
      writeStored(mode);
      syncUrl(mode);
    },
  });
}
