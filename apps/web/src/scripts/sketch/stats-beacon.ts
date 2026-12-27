/**
 * 研究用の統計の環境計測 (#825) と制作過程の計測 (#826) (ADR 0126 決定 5)。作品ページだけが使う。
 *
 * 「作品が前面で連続 5 秒動いた表示につき 1 回」、受け口 (`apps/stats`) へ `{ v, m: "view" }`
 * だけを送る。識別子・URL・作品の ID・時刻は送らない。国・地方・OS・端末は受け口が要求から
 * 粗く分類する。
 *
 * 送らないとき (どれか 1 つで止める):
 *
 * - 本体の答えが `counts` でない (ログイン中・EU / EEA など — ADR 0815 決定 1)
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
 *
 * 制作過程の計測 (`startStatsProcess`) は、コードを開く・過去の版を選ぶ・エディタを開くの
 * それぞれで「その操作ができた表示」と「その表示での最初の明示操作」を 1 回ずつ送る。何を
 * いつ送るかは `ProcessStatsLedger` が決め、ここは送ってよいかの確かめ (上と同じ) と送信を持つ。
 * どれが明示操作かは知らせる側 (表示モード・シークバー・エディタへのリンク) が決める。
 */

import {
  STATS_SPEC_VERSION,
  statsEventBody,
  type StatsEvent,
} from "@p5stage/shared";

import { ViewDwell } from "../../lib/sketches/views";
import {
  ProcessStatsLedger,
  type ProcessMetric,
} from "../../lib/stats/process";
import {
  STATS_VIEW_DWELL_MS,
  foregroundOf,
  researchStatsAllowed,
} from "../../lib/stats/research";
import { researchMode } from "../stats/research-mode";
import { readBrowserStatsSignals } from "../stats/signals";

/** いまのブラウザの信号で、送ってよいか。 */
export function allowedNow(): boolean {
  return researchStatsAllowed(readBrowserStatsSignals());
}

/** 受け口へ 1 件送る。本体の答えが `counts` と分かっているときだけ呼ぶ。 */
export async function postStats(
  endpoint: string,
  event: StatsEvent
): Promise<void> {
  try {
    await fetch(endpoint, {
      method: "POST",
      body: statsEventBody(event),
      keepalive: true,
      mode: "no-cors",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      cache: "no-store",
    });
  } catch {
    // 送れないだけ。閲覧は何も変わらない。
  }
}

/** ログイン中の人の操作は件数に入れない。本体に尋ねた答えが `counts` のときだけ送る。 */
async function sendStats(endpoint: string, event: StatsEvent): Promise<void> {
  const mode = await researchMode().catch(() => null);
  if (mode === "counts") await postStats(endpoint, event);
}

/**
 * 送る直前の確かめ。見張りの間に変わりうるもの (別のタブで停止した・作者が限定公開にした・
 * 前面でなくなった) を見直す。
 */
function sendableNow(root: HTMLElement): boolean {
  if (root.dataset.visibility !== "public") return false;
  if (foregroundOf(document.visibilityState) !== true) return false;
  return allowedNow();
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
      if (!sendableNow(root)) return;
      void sendStats(endpoint, { v: STATS_SPEC_VERSION, m: "view" });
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

/** 制作過程の計測を知らせる口。知らせるのは明示操作だけ (復元・自動更新は知らせない)。 */
export interface StatsProcess {
  /** その操作ができるようになった。 */
  available(metric: ProcessMetric): void;
  /** その操作を明示的に行った。 */
  used(metric: ProcessMetric): void;
}

/**
 * 制作過程の計測を始める (#826)。送らない作品・環境なら `null` (誰も何も知らせなくてよい)。
 */
export function startStatsProcess(root: HTMLElement): StatsProcess | null {
  const endpoint = root.dataset.statsEndpoint;
  if (!endpoint) return null;
  const foreground = foregroundOf(document.visibilityState);
  if (foreground === null) return null;
  if (!allowedNow()) return null;

  const ledger = new ProcessStatsLedger(foreground);
  const flush = (events: readonly StatsEvent[]): void => {
    if (events.length === 0 || !sendableNow(root)) return;
    for (const event of events) void sendStats(endpoint, event);
  };
  document.addEventListener("visibilitychange", () => {
    // 分からなくなったら前面ではないものとして扱う (送らない)。
    flush(
      ledger.setForeground(foregroundOf(document.visibilityState) === true)
    );
  });
  return {
    available: (metric) => flush(ledger.available(metric)),
    used: (metric) => flush(ledger.used(metric)),
  };
}
