/**
 * 作品ページの閲覧の知らせ (#201 / ADR 0033 の決定 3)。
 *
 * サーバの配信では数えず、**作品が実際に数秒動いたら**ここが beacon を送る。作品ページは
 * 共有キャッシュに載るので、描くときに数える作りはキャッシュが効くほど数え漏れる。
 * beacon はキャッシュされないので、毎回 Worker に届く。
 *
 * いつ送るかは `ViewDwell` (`lib/sketches/views.ts`) が決める。ここは DOM との継ぎ目だけ。
 *
 * 送るのは**作品ページだけ**。エディタでの実行は閲覧ではないので、ここを通さない。
 */

import {
  alreadyViewed,
  VIEW_DWELL_MS,
  viewBeaconPath,
  viewDayKey,
  viewedStorageKey,
  ViewDwell,
} from "../../lib/sketches/views";

/** sessionStorage を読む。使えない環境 (プライベートブラウズの一部) では `null`。 */
function readViewed(sketchId: string): string | null {
  try {
    return window.sessionStorage.getItem(viewedStorageKey(sketchId));
  } catch {
    return null;
  }
}

function writeViewed(sketchId: string, day: string): void {
  try {
    window.sessionStorage.setItem(viewedStorageKey(sketchId), day);
  } catch {
    // 残せないだけ。再読み込みでもう 1 回送るが、サーバ側の重複の除去で 1 件にまとまる。
  }
}

/**
 * 閲覧の見張りを始める。**このタブが今日もう送っていれば `null`** (何も見張らない)。
 *
 * 返したものに、作品が画面に出たこと (`rendered`) と、数えてよい相手だと分かったこと
 * (`allow`) を知らせる。両方が揃い、見えている状態で数秒経ったら 1 回だけ送る。
 */
export function startViewBeacon(sketchId: string): ViewDwell | null {
  if (sketchId === "") return null;
  // 同じタブでの再読み込みを数えない。別のタブ・別のブラウザの分はサーバがまとめる。
  if (alreadyViewed(readViewed(sketchId), viewDayKey(Date.now()))) return null;

  const dwell = new ViewDwell({
    dwellMs: VIEW_DWELL_MS,
    visible: document.visibilityState === "visible",
    schedule: (fn, ms) => {
      const timer = window.setTimeout(fn, ms);
      return () => window.clearTimeout(timer);
    },
    send: () => {
      // 応答は読まない。届かなくても閲覧は何も変わらない。
      if (navigator.sendBeacon(viewBeaconPath(sketchId))) {
        writeViewed(sketchId, viewDayKey(Date.now()));
      }
    },
  });

  document.addEventListener("visibilitychange", () => {
    dwell.setVisible(document.visibilityState === "visible");
  });
  return dwell;
}
