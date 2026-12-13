/**
 * プライバシーポリシーの「研究用の統計」の節の、停止 / 再開の操作 (#827 / #853 —
 * ADR 0126 決定 3・4)。
 *
 * - 状態は `researchStatsState` の 4 つ (送っている・止めた・GPC / DNT・保存できない)。
 *   節の中の `data-show` に並べた状態の要素だけを見せる
 * - 止める・再開するは端末内の停止の印 (`p5stage:stats-opt-out`) を書く / 消すだけ。
 *   サーバには何も送らず、ログインも要らない
 * - GPC / DNT・保存できない環境では操作を出さない (HTML の側で操作に `data-show` を付けない)
 * - 別のタブで変えたら (`storage` イベント) 読み直す
 *
 * JS が無いときは HTML のまま (状態の文と操作は `hidden`、JS が要る旨の文だけが見える)。
 * JS が無ければ作品ページも送らないので、その文はそう書く。
 */

import {
  STATS_OPT_OUT_STORAGE_KEY,
  researchStatsState,
  writeStatsOptOut,
  type ResearchStatsState,
} from "../../lib/stats/research";
import { readBrowserStatsSignals } from "./signals";

function render(root: HTMLElement): ResearchStatsState {
  const state = researchStatsState(readBrowserStatsSignals());
  root.dataset.state = state;
  for (const el of root.querySelectorAll<HTMLElement>("[data-show]")) {
    el.hidden = !(el.dataset.show ?? "").split(/\s+/).includes(state);
  }
  return state;
}

export function mountResearchStatsControl(root: HTMLElement): void {
  const actions = root.querySelectorAll<HTMLButtonElement>(
    "button[data-stats-action]"
  );
  for (const button of actions) {
    button.addEventListener("click", () => {
      writeStatsOptOut(
        () => window.localStorage,
        button.dataset.statsAction === "stop"
      );
      render(root);
      // 押したボタンは隠れるので、見えるようになった方 (止める ⇔ 再開する) へ移す。
      // 書けなかったときは同じ状態のままで、押したボタンが残る。
      const next = Array.from(actions).find((action) => !action.hidden);
      next?.focus();
    });
  }
  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key === STATS_OPT_OUT_STORAGE_KEY) {
      render(root);
    }
  });
  render(root);
}
