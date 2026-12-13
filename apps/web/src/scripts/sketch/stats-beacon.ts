/**
 * 研究用の統計の環境計測 (#825 / ADR 0126 決定 5)。作品ページだけが使う。
 *
 * 「作品が前面で連続 5 秒動いた表示につき 1 回」、受け口 (`apps/stats`) へ `{ v, m: "view" }`
 * だけを送る。識別子・URL・作品の ID・時刻は送らない。国・地方・OS・端末は受け口が要求から
 * 粗く分類する。
 *
 * 送らないとき (どれか 1 つで止める):
 *
 * - ページが送り先を持たない (限定公開・ポリシーの版が `null`・受け口が未設定 — サーバが決める)
 * - 端末内の停止の印・Global Privacy Control / DNT・保存できない環境 (`researchStatsAllowed`)
 * - 前面かどうか分からない・送る時点で一般公開でなくなった (作者がこの場で限定公開にした)
 *
 * 送り方は `fetch` の `keepalive` で、`text/plain` の本文だけを持つ単純な要求にする
 * (プリフライトが要らない)。`sendBeacon` は Cookie と Referer を外せないので使わない
 * (ADR 0126 決定 6 — 認証・Cookie・Referer は付けない)。応答は読まない。失敗しても閲覧は
 * 何も変わらず、送り直さない。
 *
 * いつ送るかの見張りは閲覧数と同じ `ViewDwell` (前面で連続してその長さ動いたら 1 回)。
 */

import { STATS_SPEC_VERSION, statsEventBody } from "@p5stage/shared";

import { ViewDwell } from "../../lib/sketches/views";
import {
  STATS_VIEW_DWELL_MS,
  foregroundOf,
  readStatsStorage,
  researchStatsAllowed,
} from "../../lib/stats/research";

/** いまのブラウザの信号で、送ってよいか。 */
function allowedNow(): boolean {
  const nav = navigator as Navigator & {
    readonly globalPrivacyControl?: unknown;
    readonly msDoNotTrack?: unknown;
  };
  const win = window as Window & { readonly doNotTrack?: unknown };
  return researchStatsAllowed({
    globalPrivacyControl: nav.globalPrivacyControl,
    doNotTrack: [nav.doNotTrack, win.doNotTrack, nav.msDoNotTrack],
    storage: readStatsStorage(() => window.localStorage),
  });
}

function send(endpoint: string): void {
  try {
    void fetch(endpoint, {
      method: "POST",
      body: statsEventBody({ v: STATS_SPEC_VERSION, m: "view" }),
      keepalive: true,
      mode: "no-cors",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      cache: "no-store",
    }).catch(() => undefined);
  } catch {
    // 送れないだけ。閲覧は何も変わらない。
  }
}

/**
 * 環境計測の見張りを始める。送らない作品・環境なら `null` (何も見張らない)。
 * 返したものに、作品が画面に出たこと (`rendered`) を知らせる。
 */
export function startStatsViewBeacon(root: HTMLElement): ViewDwell | null {
  const endpoint = root.dataset.statsEndpoint;
  if (!endpoint) return null;
  const foreground = foregroundOf(document.visibilityState);
  if (foreground === null) return null;
  if (!allowedNow()) return null;

  const dwell = new ViewDwell({
    dwellMs: STATS_VIEW_DWELL_MS,
    visible: foreground,
    schedule: (fn, ms) => {
      const timer = window.setTimeout(fn, ms);
      return () => window.clearTimeout(timer);
    },
    send: () => {
      // 見張りの間に変わりうるものは、送る直前に確かめ直す (別のタブで停止した・
      // 作者が限定公開にした・前面でなくなった)。
      if (root.dataset.visibility !== "public") return;
      if (foregroundOf(document.visibilityState) !== true) return;
      if (!allowedNow()) return;
      send(endpoint);
    },
  });
  // 作者かどうかでは分けない (表示の回数を数える)。数えてよい相手かの判定は上で済んでいる。
  dwell.allow();

  document.addEventListener("visibilitychange", () => {
    const state = foregroundOf(document.visibilityState);
    // 分からなくなったら前面ではないものとして見張りを止める。
    dwell.setVisible(state === true);
  });
  return dwell;
}
