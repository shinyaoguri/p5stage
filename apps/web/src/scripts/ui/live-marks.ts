/**
 * 開いたままの一覧から、終わったライブの「ライブ」の印を外す (#428 / ADR 0037 の追記)。
 *
 * カードの印は HTML を描いた時点の値なので、ページを開いたままだと作者がエディタを
 * 閉じても残り続ける。ここでは 1 分ごとにライブ中の作品 ID を引き、もう無い作品の
 * 印を外す。リアルタイムには追わない — 印が消えるまでは 失効 (90〜150 秒) +
 * 応答のキャッシュ (30 秒) + この間隔 (60 秒) で、数分の内に収まる。
 *
 * 守ること:
 *
 * - **印が 1 つも無いページでは引かない**。無限スクロールが印の付いたカードを後から
 *   足すことがあるので、間隔ごとに DOM を数え直す (数えるだけなら費用は無い)
 * - **タブが裏にある間は引かない**。表に戻ったとき、間隔を過ぎていればすぐ 1 回引く
 * - 引けなかった・形の違う応答は何もしない (印を残す方に倒す — `marksToClear`)
 * - 付けはしない (`lib/live/live-marks.ts`)
 */

import { LIVE_SKETCH_IDS_PATH, marksToClear } from "../../lib/live/live-marks";

/** 印の要素 (SketchGrid.astro)。値は作品 ID。 */
export const LIVE_MARK_SELECTOR = "[data-live-sketch-id]";

/** 引き直す間隔。応答は共有キャッシュに 30 秒載るので、これより詰めても新しくならない。 */
const CHECK_INTERVAL_MS = 60_000;

/** ページ全体の印を見張り始める。一覧が複数あっても 1 度だけ呼ぶ。 */
export function startLiveMarks(root: Document = document): void {
  let lastCheck = Date.now();
  let checking = false;

  const marks = (): HTMLElement[] => [
    ...root.querySelectorAll<HTMLElement>(LIVE_MARK_SELECTOR),
  ];

  const check = async (): Promise<void> => {
    if (checking || root.visibilityState !== "visible") return;
    if (marks().length === 0) return;
    checking = true;
    lastCheck = Date.now();
    try {
      const response = await fetch(LIVE_SKETCH_IDS_PATH);
      if (!response.ok) return;
      const body: unknown = await response.json();
      // 待っている間に無限スクロールが足した印も含めて判断する。
      const current = marks();
      const clear = marksToClear(
        current.map((mark) => mark.dataset.liveSketchId ?? ""),
        body
      );
      for (const mark of current) {
        if (clear.has(mark.dataset.liveSketchId ?? "")) mark.remove();
      }
    } catch {
      // 回線が無い・応答が JSON でない。次の間隔でまた引く。
    } finally {
      checking = false;
    }
  };

  setInterval(() => void check(), CHECK_INTERVAL_MS);
  root.addEventListener("visibilitychange", () => {
    if (Date.now() - lastCheck >= CHECK_INTERVAL_MS) void check();
  });
}
