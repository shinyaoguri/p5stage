/**
 * 作品ページの、ログイン中の人の操作の記録 (#1342 / ADR 0815 決定 3・5)。
 *
 * 何をいつ残すかは `LogRecorder` が決める。ここは、対象が見えているかと閲覧者の操作を画面から
 * 読み、本体の API へ送る。
 *
 * 見えているとみなすのは、一般公開の作品のページが前面にあり、対象が画面の中にある間だけ。
 * 作品は画面に出てから数える。過去の版を見ている間は「作品」ではなく「過去の版」とする。
 * 重ね・分割では作品とコードの両方が見えている。視線や注視を表すものではない。
 */

import type { AppendResult, ResearchLogEvent } from "@p5stage/shared";

import { sketchViewModeFromUrl } from "../../lib/sketches/view-mode";
import { LogRecorder, type Target } from "../../lib/stats/log-recorder";
import { foregroundOf, researchStatsAllowed } from "../../lib/stats/research";
import { revisionBack, workFeatures } from "../../lib/stats/work-features";
import { researchMode } from "../stats/research-mode";
import { readBrowserStatsSignals } from "../stats/signals";
import { discardVisit, tabIds, visits } from "../stats/visits";

/** 溜まった操作を送り、訪問の期限を確かめる間隔。 */
const TICK_MS = 10_000;

/** 作品ページの部品が知らせること。操作は、閲覧者が自分で行ったものだけ。 */
export interface ResearchLogPage {
  /** 作品が画面に出た。 */
  rendered(): void;
  code(to: "open" | "closed"): void;
  /** 版を選んだ。最新からいくつ前か。 */
  revision(back: number): void;
  remix(): void;
  editor(): void;
}

async function send(
  visit: string,
  events: readonly ResearchLogEvent[]
): Promise<AppendResult> {
  // 別のタブで止めた・GPC を有効にした。
  if (!researchStatsAllowed(readBrowserStatsSignals())) return "closed";
  const response = await fetch(`/api/research/visits/${visit}/events`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(events),
    keepalive: true,
  });
  if (response.status === 429 || response.status >= 500) return "limited";
  if (!response.ok) return "closed";
  const { open } = (await response.json()) as { open?: unknown };
  return open === true ? "open" : "closed";
}

/** 画面の中にある対象を見張る。閉じたコードは `display: none` なので、画面の外と同じに扱える。 */
function watchTargets(
  root: HTMLElement,
  onChange: () => void
): (target: "work" | "code") => boolean {
  const inside = new Set<Element>();
  const targets = {
    work: root.querySelector("#stage"),
    code: root.querySelector(".sketch-code"),
  };
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) inside.add(entry.target);
      else inside.delete(entry.target);
    }
    onChange();
  });
  for (const element of Object.values(targets)) {
    if (element !== null) observer.observe(element);
  }
  return (target) => {
    const element = targets[target];
    return element !== null && inside.has(element);
  };
}

/**
 * 記録を始める。送らない作品・環境では何もせず、知らせも捨てる。
 *
 * @param own 作者本人か。分かるまで記録を始めない
 * @param content 表示中の作品のファイル。中身が届いてから解決する
 */
export function startResearchLog(
  root: HTMLElement,
  own: Promise<boolean>,
  content: Promise<Readonly<Record<string, string>>>
): ResearchLogPage {
  // 切り替えると `?view=` の値も変わるので、開いたときの URL で決める。
  const linked = sketchViewModeFromUrl(window.location.search) !== null;
  let rendered = false;
  let recorder: LogRecorder | null = null;
  let waiting: ((ready: LogRecorder) => void)[] | null = [];
  let update = (): void => undefined;

  /** 記録を始めたら `true`。 */
  const run = async (): Promise<boolean> => {
    if (!root.dataset.statsEndpoint) return false;
    if (foregroundOf(document.visibilityState) === null) return false;
    if (!researchStatsAllowed(readBrowserStatsSignals())) return false;
    if ((await researchMode()) !== "log") {
      discardVisit();
      return false;
    }
    const [isOwn, files] = await Promise.all([own, content]);
    const history = root.querySelectorAll(".sketch-history-list > li").length;
    const ready = new LogRecorder(
      {
        entry: linked ? "linked" : "plain",
        relation: isOwn ? "own" : "other",
        live: root.dataset.broadcasting === "1" ? "yes" : "no",
        ...workFeatures({
          files,
          revisions: Math.max(history, 1),
          remix: root.dataset.remix !== undefined,
        }),
      },
      { now: () => Date.now(), visits, tab: tabIds(), send }
    );
    const shows = watchTargets(root, () => update());
    update = () => {
      const visible = new Set<Target>();
      if (
        root.dataset.visibility === "public" &&
        foregroundOf(document.visibilityState) === true
      ) {
        if (rendered && shows("work")) {
          visible.add(root.dataset.past === undefined ? "work" : "past");
        }
        if (shows("code")) visible.add("code");
      }
      ready.setVisible(visible);
      if (visible.size === 0) return;
      recorder = ready;
      for (const operate of waiting ?? []) operate(ready);
      waiting = null;
    };
    document.addEventListener("visibilitychange", () => update());
    window.addEventListener("pagehide", () => ready.setVisible(new Set()));
    new MutationObserver(() => update()).observe(root, {
      attributeFilter: ["data-past", "data-visibility"],
    });
    window.setInterval(() => void ready.tick(), TICK_MS);
    return true;
  };
  const operate = (act: (ready: LogRecorder) => void): void => {
    if (recorder === null) waiting?.push(act);
    else act(recorder);
  };

  void run()
    .catch(() => false)
    .then((started) => {
      if (!started) waiting = null;
    });

  return {
    rendered() {
      rendered = true;
      update();
    },
    code: (to) => operate((ready) => ready.operate("code", { to })),
    revision: (back) =>
      operate((ready) =>
        ready.operate("revision", { back: revisionBack(back) })
      ),
    remix: () => operate((ready) => ready.operate("remix", {})),
    editor: () => operate((ready) => ready.operate("editor", {})),
  };
}
