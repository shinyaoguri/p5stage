/**
 * 研究用の統計に関わるブラウザの信号を読む (#825 / #827 — ADR 0126 決定 3)。
 *
 * 作品ページの送信 (`scripts/sketch/stats-beacon.ts`) と、プライバシーポリシーの節の停止の
 * 操作 (`scripts/stats/research-control.ts`) が同じ読み方をする。送るかどうかと、節に出す
 * 状態がずれないように。
 */

import { readStatsStorage, type StatsSignals } from "../../lib/stats/research";

export function readBrowserStatsSignals(): StatsSignals {
  const nav = navigator as Navigator & {
    readonly globalPrivacyControl?: unknown;
    readonly msDoNotTrack?: unknown;
  };
  const win = window as Window & { readonly doNotTrack?: unknown };
  return {
    globalPrivacyControl: nav.globalPrivacyControl,
    doNotTrack: [nav.doNotTrack, win.doNotTrack, nav.msDoNotTrack],
    storage: readStatsStorage(() => window.localStorage),
  };
}
