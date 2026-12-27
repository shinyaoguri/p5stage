/**
 * 作品ページの、見えていた時間と操作の記録 (#1342 / ADR 0815 決定 2・3・5)。
 *
 * ログイン中の人は操作を 1 件ずつ本体の API へ (`LogRecorder`)、未ログインの人は離れるときに要約を
 * 1 件だけ受け口へ (`PageSummary`) 送る。ここは、対象が見えているかと閲覧者の操作を画面から読む。
 *
 * 見えているとみなすのは、一般公開の作品のページが前面にあり、対象が画面の中にある間だけ。
 * 作品は画面に出てから数える。過去の版を見ている間は「作品」ではなく「過去の版」とする。
 * 重ね・分割では作品とコードの両方が見えている。視線や注視を表すものではない。
 */

import {
  STATS_SPEC_VERSION,
  type AppendResult,
  type ResearchLogEvent,
  type SketchFiles,
} from "@p5stage/shared";

import { sketchViewModeFromUrl } from "../../lib/sketches/view-mode";
import { LogRecorder, type Target } from "../../lib/stats/log-recorder";
import { PageSummary } from "../../lib/stats/page-summary";
import { foregroundOf } from "../../lib/stats/research";
import { revisionBack, workFeatures } from "../../lib/stats/work-features";
import { researchMode } from "../stats/research-mode";
import { discardVisit, tabIds, visits } from "../stats/visits";
import { allowedNow, postStats } from "./stats-beacon";

/** 溜まった操作を送り、訪問の期限を確かめる間隔。 */
const TICK_MS = 10_000;

/** 作品ページの部品が知らせること。操作は、閲覧者が自分で行ったものだけ。 */
export interface ResearchPage {
  /** 作品が画面に出た。 */
  rendered(): void;
  code(to: "open" | "closed"): void;
  /** 版を選んだ。最新からいくつ前か。 */
  revision(back: number): void;
  remix(): void;
  editor(): void;
}

async function sendLog(
  visit: string,
  events: readonly ResearchLogEvent[]
): Promise<AppendResult> {
  // 別のタブで止めた・GPC を有効にした。
  if (!allowedNow()) return "closed";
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

/** 画面から知らせる先。ログイン中は操作の記録、未ログインは要約。 */
type Sink = Pick<LogRecorder, "setVisible" | "operate">;

/** この表示でできた操作。どちらも、できるようになったときに画面に出る。 */
function availableActions(root: HTMLElement): Set<"code" | "revision"> {
  const actions = new Set<"code" | "revision">();
  const shown = (selector: string) =>
    root.querySelector<HTMLElement>(selector)?.hidden === false;
  if (shown("#sketch-view-mode")) actions.add("code");
  if (shown("#sketch-scrub")) actions.add("revision");
  return actions;
}

/**
 * 記録を始める。送らない作品・環境では何もせず、知らせも捨てる。
 *
 * @param own 作者本人か。分かるまで記録を始めない
 * @param content 表示中の作品のファイル。中身が届いてから解決する
 */
export function startResearchPage(
  root: HTMLElement,
  own: Promise<boolean>,
  content: Promise<SketchFiles>
): ResearchPage {
  // 切り替えると `?view=` の値も変わるので、開いたときの URL で決める。
  const entry =
    sketchViewModeFromUrl(window.location.search) === null ? "plain" : "linked";
  const now = () => Date.now();
  let rendered = false;
  let sink: Sink | null = null;
  let waiting: ((ready: Sink) => void)[] | null = [];
  let update = (): void => undefined;

  /** 見えている対象を知らせ続ける。初めて見えたら、待たせていた操作も知らせる。 */
  const connect = (ready: Sink): void => {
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
      sink = ready;
      for (const act of waiting ?? []) act(ready);
      waiting = null;
    };
    document.addEventListener("visibilitychange", () => update());
    new MutationObserver(() => update()).observe(root, {
      attributeFilter: ["data-past", "data-visibility"],
    });
  };

  /** 記録を始めたら `true`。 */
  const run = async (): Promise<boolean> => {
    const endpoint = root.dataset.statsEndpoint;
    if (!endpoint) return false;
    if (foregroundOf(document.visibilityState) === null) return false;
    if (!allowedNow()) return false;
    const mode = await researchMode();
    if (mode !== "log") discardVisit();
    if (mode === "off") return false;

    const [isOwn, files] = await Promise.all([own, content]);
    const history = root.querySelectorAll(".sketch-history-list > li").length;
    const base = {
      entry,
      live: root.dataset.broadcasting === "1" ? "yes" : "no",
      ...workFeatures({
        files,
        revisions: Math.max(history, 1),
        remix: root.dataset.remix !== undefined,
      }),
    } as const;

    if (mode === "log") {
      const log = new LogRecorder(
        { ...base, relation: isOwn ? "own" : "other" },
        { now, visits, tab: tabIds(), send: sendLog }
      );
      connect(log);
      window.addEventListener("pagehide", () => log.setVisible(new Set()));
      window.setInterval(() => void log.tick(), TICK_MS);
      return true;
    }

    const summary = new PageSummary(now);
    connect(summary);
    window.addEventListener(
      "pagehide",
      () => {
        const page = summary.build(base, availableActions(root));
        if (page === null || !allowedNow()) return;
        if (root.dataset.visibility !== "public") return;
        // 離れる間は待てないので、開いたときに分かった `counts` のまま、その場で送る。
        void postStats(endpoint, { v: STATS_SPEC_VERSION, m: "page", s: page });
      },
      { once: true }
    );
    return true;
  };
  const operate = (act: (ready: Sink) => void): void => {
    if (sink === null) waiting?.push(act);
    else act(sink);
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
