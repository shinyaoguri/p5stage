/**
 * 一覧のカードの動くサムネイルを、画面に出ている間だけ再生する (#268 / ADR 0042)。
 *
 * 動くサムネイルは保存のときに撮った数秒の動画で、**他人のコードを実行しない**。
 * ホバー再生 (`card-player.ts`) が 1 枚に絞った理由 — WebGL の描画領域の上限・
 * 他人のコード N 本分の CPU・Workers のリクエスト数の上限 — のどれにも当たらないので、
 * 画面に出ているカードは何枚でも同時に動かす。
 *
 * 守ること:
 *
 * - **動きを減らす設定 (`prefers-reduced-motion: reduce`) では再生しない**。設定は開いて
 *   いる間にも変えられるので、変化を追って止める・動かす
 * - **画面の外では止める** (デコードの CPU を使わない)
 * - 音は無い (`muted` で撮った動画にも音声トラックは無い)
 * - JS が無ければ、静止画 (poster) のまま。`<video>` は `preload="none"` なので、
 *   再生するまで動画を取りに行かない
 */

import { REDUCED_MOTION_QUERY } from "./reduced-motion";

/** 動くサムネイルの `<video>` (SketchGrid.astro)。 */
export const CARD_MOTION_SELECTOR = "video[data-card-motion]";

/** 画面の手前でも少し先に動かし始める余白。スクロールして現れた瞬間に止まって見えない。 */
const VIEW_MARGIN = "100px 0px";

/**
 * ページ全体の動くサムネイルを見張り始める。無限スクロールが後から足したカードも見る。
 *
 * `selector` を替えると、ほかの音なし・ループの動画にも同じ作法を当てられる
 * (スタジオの説明に貼った動画 — #274 / ADR 0056)。
 */
export function startCardMotion(
  root: Document | Element = document,
  selector: string = CARD_MOTION_SELECTOR
): void {
  if (typeof IntersectionObserver === "undefined") return;

  const reduced = window.matchMedia(REDUCED_MOTION_QUERY);
  const visible = new Set<HTMLVideoElement>();

  const play = (video: HTMLVideoElement): void => {
    // 自動再生が断られても (省電力の設定など) 静止画が残るだけ。
    void video.play().catch(() => {});
  };
  const sync = (video: HTMLVideoElement): void => {
    if (visible.has(video) && !reduced.matches) play(video);
    else video.pause();
  };

  const view = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const video = entry.target as HTMLVideoElement;
        if (entry.isIntersecting) visible.add(video);
        else visible.delete(video);
        sync(video);
      }
    },
    { rootMargin: VIEW_MARGIN }
  );

  const observeAll = (scope: Document | Element): void => {
    for (const video of scope.querySelectorAll<HTMLVideoElement>(selector)) {
      view.observe(video);
    }
  };
  observeAll(root);

  new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.matches(selector)) {
          view.observe(node as HTMLVideoElement);
        }
        observeAll(node);
      }
    }
  }).observe(root, { childList: true, subtree: true });

  reduced.addEventListener("change", () => {
    for (const video of visible) sync(video);
  });
}
