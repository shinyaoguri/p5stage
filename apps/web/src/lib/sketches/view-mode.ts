/**
 * 表示モードの決め方 (#321 / ADR 0052 → #466 / ADR 0079 → #633 / ADR 0099 決定 4)。
 * DOM に触らない部分だけを置く (単体テストのため)。組み立ては
 * scripts/sketch/sketch-view-mode.ts (作品ページ) と edit.astro (エディタ)。
 *
 * 見え方は 2 つの値で決まる。
 *
 * - **コード** (`code`): コードを出すか。隠している間は作品に触る
 * - **分ける** (`split`): 出したときに、コードを作品に重ねるか隣に並べるか
 *
 * 作品ページの `data-view` と `?view=` の値 (`work` / `overlay` / `split`) は、この 2 つを
 * 1 列に並べたもの。共有済みのリンクと覚えた値を生かすため、値そのものは変えずに読み替える。
 *
 * - `work` (作品): コードを隠す。作品ページの既定
 * - `overlay` (重ね): コードを出して作品に重ねる
 * - `split` (分ける): コードを出して作品と並べる
 */

export const SKETCH_VIEW_MODES = ["work", "overlay", "split"] as const;

export type SketchViewMode = (typeof SKETCH_VIEW_MODES)[number];

export const DEFAULT_SKETCH_VIEW_MODE: SketchViewMode = "work";

/** 今の見え方。両画面で同じ形。 */
export interface CodeView {
  /** コードを出しているか。 */
  readonly code: boolean;
  /**
   * 出したときに分けるか。**コードを隠している間も覚えている** — 隠して出し直すと前の
   * 並べ方に戻る (ADR 0099 決定 4)。
   */
  readonly split: boolean;
}

/** `localStorage` のキー (コードを出すか、出したならどう並べるか)。 */
export const SKETCH_VIEW_MODE_STORAGE_KEY = "p5stage:sketch-view-mode";

/**
 * `localStorage` のキー (並べ方だけ)。コードを隠した値 (`work`) は並べ方を持たないので、
 * 出し直したときに戻る先を別に覚える。
 */
export const SKETCH_VIEW_ARRANGEMENT_STORAGE_KEY =
  "p5stage:sketch-view-arrangement";

/** URL の問い合わせのキー (`?view=split`)。 */
export const SKETCH_VIEW_MODE_PARAM = "view";

/**
 * ADR 0052 の頃の値の読み替え。覚えた値と、共有済みの `?view=` のリンクを生かす。
 *
 * - `interact` (重ね・操作 — コードを薄く被せて作品を触る) → 作品を触るための形なので `work`
 * - `read` (重ね・読む) → 同じ振る舞いの `overlay`
 */
const LEGACY_SKETCH_VIEW_MODES: Readonly<Record<string, SketchViewMode>> = {
  interact: "work",
  read: "overlay",
};

/** 今の値か、読み替えられる古い値なら、今の値で返す。どれでもなければ null。 */
function toSketchViewMode(value: string | null): SketchViewMode | null {
  if (value === null) return null;
  if ((SKETCH_VIEW_MODES as readonly string[]).includes(value)) {
    return value as SketchViewMode;
  }
  return Object.hasOwn(LEGACY_SKETCH_VIEW_MODES, value)
    ? (LEGACY_SKETCH_VIEW_MODES[value] ?? null)
    : null;
}

/**
 * 表示モードを決める。URL の指定 → 覚えた値 → 既定。どちらも正しい値のときだけ採る
 * (手で書き換えた URL で、どれでもない形にならない)。
 */
export function resolveSketchViewMode(
  search: string,
  stored: string | null
): SketchViewMode {
  const fromUrl = toSketchViewMode(
    new URLSearchParams(search).get(SKETCH_VIEW_MODE_PARAM)
  );
  if (fromUrl !== null) return fromUrl;
  return toSketchViewMode(stored) ?? DEFAULT_SKETCH_VIEW_MODE;
}

/** 見え方を作品ページの値へ。コードを隠していれば並べ方を問わず `work`。 */
export function sketchViewModeOf(view: CodeView): SketchViewMode {
  if (!view.code) return "work";
  return view.split ? "split" : "overlay";
}

/**
 * 作品ページの見え方を決める。出し入れと並べ方は `resolveSketchViewMode` の値から読み、
 * その値が並べ方を持たない (`work`) ときだけ、別に覚えた並べ方を使う (無ければ重ね)。
 */
export function resolveSketchCodeView(
  search: string,
  storedMode: string | null,
  storedArrangement: string | null
): CodeView {
  const mode = resolveSketchViewMode(search, storedMode);
  if (mode !== "work") return { code: true, split: mode === "split" };
  return { code: false, split: storedArrangement === "split" };
}

/**
 * エディタの見え方。並べ方の正本は設定の `layout`、出し入れの正本は操作モード
 * (ADR 0031。コードを隠している間が操作モード)。古い 3 択の 重ね・操作 → 隠す /
 * 重ね・編集 → 出す・重ね / 分割 → 出す・分ける は、この 2 つの組から同じに読める。
 */
export function editorCodeView(
  layout: "overlay" | "split",
  interacting: boolean
): CodeView {
  return { code: !interacting, split: layout === "split" };
}

/**
 * 実際に描く並べ方。コードを隠している間は分けない (作品を全面に描く)。設定の
 * `layout` は変えずに、画面にだけこちらを当てる。
 */
export function effectiveLayout(view: CodeView): "overlay" | "split" {
  return view.code && view.split ? "split" : "overlay";
}

/** 「コード」を押した (⌘/Ctrl + `\`)。出し入れだけを反転し、並べ方は覚えたまま。 */
export function toggleCode(view: CodeView): CodeView {
  return { code: !view.code, split: view.split };
}

/**
 * 「分ける」を押した (⌘/Ctrl + Shift + `\`)。コードを出している間は並べ方を反転する。
 * 隠している間 (ボタンは出ず、キーだけが届く) は、出して分ける — 隠したまま並べ方だけ
 * 変えても見えないため。
 */
export function toggleSplit(view: CodeView): CodeView {
  if (!view.code) return { code: true, split: true };
  return { code: true, split: !view.split };
}
