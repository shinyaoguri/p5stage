/**
 * 作品に重ねたコードの色を、作品の明るさに合わせる (#1276)。作品ページと、コレクションの 1 本を
 * 大きく見る枠 (#1419) で使う。重ねている間 (`root` の `data-view` が `overlay`) だけ動く。
 */

import { THEME_CHANGE_EVENT } from "../../lib/theme";
import { ArtInk, visibleLines } from "../ui/art-ink";
import { currentGround } from "../ui/page-theme";

export interface SketchCodeInkOptions {
  /** 見え方 (`data-view`) を持つ要素。 */
  readonly root: HTMLElement;
  readonly stage: HTMLElement;
  /** コードの欄。 */
  readonly code: HTMLElement;
  /** 欄の中の、文字を塗る `<pre>`。差し替わるので使うたびに引く。 */
  readonly blocks: () => Iterable<HTMLElement>;
  /** 動いている作品に明るさを尋ねる (`PreviewHost.requestLuma`)。 */
  readonly request: () => boolean;
}

export function startSketchCodeInk(options: SketchCodeInkOptions): ArtInk {
  const { root, stage, code, blocks, request } = options;
  const ink = new ArtInk({
    stage,
    request,
    roots: [code],
    *pieces() {
      for (const block of blocks()) yield* visibleLines(block);
    },
  });
  const sync = () =>
    ink.set(
      root.dataset.view === "overlay"
        ? { name: "", ground: currentGround(), blur: 0 }
        : null
    );
  new MutationObserver(sync).observe(root, { attributeFilter: ["data-view"] });
  window.addEventListener(THEME_CHANGE_EVENT, sync);
  sync();
  return ink;
}
