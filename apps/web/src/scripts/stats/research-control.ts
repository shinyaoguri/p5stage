/**
 * プライバシーポリシーの「利用状況の記録」の節の操作 (#1380 / ADR 1343)。
 *
 * スイッチ 1 つで、記録するかどうかを決める。ページは誰にでも同じ HTML を返すので、ログインしているかと
 * アカウントの設定はここで引く。
 *
 * - ログインしていない・まだ送り始めていない: このブラウザの停止のフラグだけを書く。サーバには送らない
 * - ログインしている: アカウントの設定を変え、このブラウザのフラグも揃える (ログアウトした後も同じになる)。
 *   フラグが残っていれば、アカウントの設定によらずこのブラウザからは送らないので、止まっていると見せる
 * - GPC / DNT・保存できないブラウザ: このブラウザからは送らない。フラグは意味を持たないので、ログインして
 *   いなければスイッチを使えなくし、していればアカウントの設定を表す
 *
 * 設定を引けない・書けないときは、止めたつもりにさせないよう、変えずに失敗と言う。
 */

import {
  STATS_OPT_OUT_STORAGE_KEY,
  researchStatsState,
  writeStatsOptOut,
} from "../../lib/stats/research";
import { legalMessages } from "../../lib/i18n/legal";
import { askIrreversible } from "../ui/irreversible-confirm";
import { pageLocale } from "../ui/page-locale";
import { readBrowserStatsSignals } from "./signals";

/** アカウントの設定。`null` はログインしていない。 */
type Account = { recording: boolean } | null;

const RECORDING = "/api/research/recording";

/** 引けなければ `"unavailable"`。 */
async function readAccount(): Promise<Account | "unavailable"> {
  try {
    const session = await fetch("/api/auth/session", {
      headers: { Accept: "application/json" },
    });
    if (!session.ok) return "unavailable";
    const { user } = (await session.json()) as { user: unknown };
    if (user === null) return null;
    const response = await fetch(RECORDING);
    if (!response.ok) return "unavailable";
    const { recording } = (await response.json()) as { recording?: unknown };
    return typeof recording === "boolean" ? { recording } : "unavailable";
  } catch {
    return "unavailable";
  }
}

async function succeeds(url: string, init: RequestInit): Promise<boolean> {
  try {
    return (await fetch(url, init)).ok;
  } catch {
    return false;
  }
}

export async function mountResearchControl(root: HTMLElement): Promise<void> {
  const t = legalMessages(pageLocale());
  const toggle = root.querySelector<HTMLInputElement>("#research-stats-switch");
  const note = root.querySelector<HTMLElement>("#research-stats-note");
  if (!toggle || !note) return;
  const account =
    root.dataset.started === undefined ? null : await readAccount();
  if (account === "unavailable") {
    toggle.indeterminate = true;
    note.textContent = t.statsUnavailable;
    return;
  }

  const render = (): void => {
    const browser = researchStatsState(readBrowserStatsSignals());
    const blocked = browser === "signal" || browser === "storage";
    toggle.disabled = blocked && account === null;
    toggle.checked =
      (account?.recording ?? !blocked) && browser !== "opted-out";
    note.textContent =
      browser === "signal"
        ? t.statsSignal
        : browser === "storage"
          ? t.statsStorage
          : browser === "opted-out" && account?.recording === true
            ? t.statsBrowserOff
            : "";
  };

  const save = async (recording: boolean): Promise<boolean> => {
    if (account !== null) {
      const saved = await succeeds(RECORDING, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recording }),
      });
      if (!saved) return false;
      account.recording = recording;
    }
    const written = writeStatsOptOut(() => window.localStorage, !recording);
    // 保存できないブラウザからはもともと送らない。アカウントの設定が変われば足りる。
    return written || account !== null;
  };

  toggle.addEventListener("change", () => {
    const recording = toggle.checked;
    toggle.disabled = true;
    void save(recording).then((saved) => {
      render();
      if (!saved) note.textContent = t.statsFailed;
      toggle.focus();
    });
  });
  // 別のタブで変えた。
  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key === STATS_OPT_OUT_STORAGE_KEY) render();
  });

  const actions = root.querySelector<HTMLElement>("#research-log-actions");
  if (actions) actions.hidden = account === null;
  root
    .querySelector<HTMLButtonElement>("#research-log-erase")
    ?.addEventListener("click", () => {
      void askIrreversible({
        title: t.logEraseTitle,
        body: t.logEraseBody,
        confirmLabel: t.logErase,
        danger: true,
        run: async () =>
          (await succeeds("/api/research/log", { method: "DELETE" }))
            ? null
            : t.statsFailed,
      }).then((erased) => {
        if (erased) note.textContent = t.logErased;
      });
    });

  render();
}
