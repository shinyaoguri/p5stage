/**
 * 作品ページの操作の記録 (#1342 / ADR 0815 決定 3〜5)。
 *
 * 見えている切り替わりだけが残ること、訪問が 30 分・24 時間で分かれること、送れなくても
 * 失わず、止められたら送らないことを、時計と通信を差し替えて見る。
 */

import {
  VISIT_MAX_MS,
  newResearchLogId,
  parseResearchLogEvents,
  type AppendResult,
  type ResearchLogEvent,
} from "@p5stage/shared";
import { beforeEach, describe, expect, it } from "vitest";

import {
  LogRecorder,
  type Target,
  type VisitStore,
} from "../src/lib/stats/log-recorder";
import {
  VISIT_IDLE_MS,
  parseVisit,
  visitContinues,
  type Visit,
} from "../src/lib/stats/visit";

const OPEN = {
  entry: "plain",
  relation: "other",
  live: "no",
  lines: "0-49",
  files: "1",
  renderer: "2d",
  assets: "none",
  history: "1",
  origin: "original",
} as const;

let now = 0;
let shared: Visit | null = null;
let answer: () => Promise<AppendResult>;
let sent: { visit: string; event: ResearchLogEvent }[] = [];

/** タブの間で共有する保存と同じ動き。 */
const store: VisitStore = {
  acquire: (at) => {
    shared =
      shared !== null && visitContinues(shared, at)
        ? { ...shared, seenAt: at }
        : { id: newResearchLogId(), startedAt: at, seenAt: at };
    return Promise.resolve(shared);
  },
  touch: (visit, at) => {
    if (shared === null) return "gone";
    if (shared.id !== visit.id || !visitContinues(shared, at)) return "over";
    shared = { ...shared, seenAt: at };
    return "same";
  },
  discard: () => {
    shared = null;
  },
};

function recorder(visits: VisitStore = store): LogRecorder {
  const tab = newResearchLogId();
  return new LogRecorder(OPEN, {
    now: () => now,
    visits,
    tab: () => tab,
    send: async (visit, events) => {
      const result = await answer();
      // 本体の API と同じ検証を通る形だけを送る。
      expect(parseResearchLogEvents(events)).toEqual(events);
      if (result === "open") {
        for (const event of events) sent.push({ visit, event });
      }
      return result;
    },
  });
}

const see = (...targets: Target[]) => new Set(targets);
const settle = () => new Promise((resolve) => setTimeout(resolve));
const line = ({ event }: (typeof sent)[number]) =>
  [event.at, event.kind, ...Object.values(event.values)].join(" ");
/** `open` の値は長いので、種類だけにする。 */
const lines = () =>
  sent.map(line).map((text) => text.replace(/open plain.*/, "open"));
const visitsSeen = () => [...new Set(sent.map(({ visit }) => visit))];
const pagesSeen = () => [...new Set(sent.map(({ event }) => event.page))];

beforeEach(() => {
  now = 1_000_000;
  shared = null;
  sent = [];
  answer = () => Promise.resolve("open");
});

describe("見えている間の記録", () => {
  it("対象ごとの切り替わりと操作を、訪問からの経過時間で残す", async () => {
    const log = recorder();
    log.setVisible(see("work"));
    await settle();
    now += 3_050;
    log.operate("code", { to: "open" });
    log.setVisible(see("work", "code"));
    now += 1_000;
    log.setVisible(see());
    await settle();
    expect(lines()).toEqual([
      "0 open",
      "0 shown work",
      "3000 code open",
      "3000 shown code",
      "4000 hidden work",
      "4000 hidden code",
    ]);
    expect(sent.map(({ event }) => event.seq)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("見えないまま閉じたページは残さない", async () => {
    const log = recorder();
    log.setVisible(see());
    log.operate("code", { to: "open" });
    log.flushNow();
    await settle();
    expect(sent).toEqual([]);
    expect(shared).toBeNull();
  });

  it("同じ見え方が続く間は増やさない", async () => {
    const log = recorder();
    for (let i = 0; i < 5; i++) {
      log.setVisible(see("work"));
      now += 10_000;
      await log.tick();
    }
    expect(lines()).toEqual(["0 open", "0 shown work"]);
  });
});

describe("訪問の区切り", () => {
  it.each([
    [VISIT_IDLE_MS - 1, 1],
    [VISIT_IDLE_MS, 2],
  ])("%d ミリ秒見えなかった後は、訪問が %d つ", async (gap, count) => {
    const log = recorder();
    log.setVisible(see("work"));
    await settle();
    log.setVisible(see());
    now += gap;
    log.setVisible(see("work"));
    await settle();
    log.setVisible(see());
    await settle();
    expect(visitsSeen()).toHaveLength(count);
    // 前の訪問と結び付けない。
    expect(pagesSeen()).toHaveLength(count);
  });

  it("ほかのタブで見えていれば、このタブが 30 分見えなくても続く", async () => {
    const log = recorder();
    log.setVisible(see("work"));
    await settle();
    log.setVisible(see());
    for (let i = 0; i < 4; i++) {
      now += VISIT_IDLE_MS / 2;
      expect(store.touch(shared!, now)).toBe("same");
    }
    log.setVisible(see("work"));
    log.setVisible(see());
    await settle();
    expect(visitsSeen()).toHaveLength(1);
  });

  it("見え続けていても 24 時間で分かれ、見えているものを新しい訪問に残し直す", async () => {
    const log = recorder();
    log.setVisible(see("work", "code"));
    await settle();
    const end = now + VISIT_MAX_MS;
    while (now < end) {
      now += 10 * 60 * 1000;
      await log.tick();
    }
    await settle();
    await log.tick();
    expect(visitsSeen()).toHaveLength(2);
    expect(lines().slice(-3)).toEqual([
      "0 open",
      "0 shown work",
      "0 shown code",
    ]);
  });

  it("別のページは同じ訪問を続ける", async () => {
    for (let page = 0; page < 2; page++) {
      const log = recorder();
      log.setVisible(see("work"));
      await settle();
      log.setVisible(see());
      await settle();
      now += 5_000;
    }
    expect(visitsSeen()).toHaveLength(1);
    expect(pagesSeen()).toHaveLength(2);
    expect(lines()[3]).toBe("5000 open");
  });

  it("壊れた値・戻った時計では、続けずに始め直す", () => {
    expect(parseVisit(null)).toBeNull();
    expect(parseVisit("{")).toBeNull();
    expect(parseVisit('{"id":"x","startedAt":1,"seenAt":1}')).toBeNull();
    const visit = { id: newResearchLogId(), startedAt: 100, seenAt: 100 };
    expect(parseVisit(JSON.stringify(visit))).toEqual(visit);
    expect(visitContinues(visit, 99)).toBe(false);
  });
});

describe("送る", () => {
  it("届かなかった分は、同じ番号で次に送り直す", async () => {
    const log = recorder();
    answer = () => Promise.reject(new Error("offline"));
    log.setVisible(see("work"));
    await settle();
    await log.tick();
    expect(sent).toEqual([]);
    answer = () => Promise.resolve("open");
    await log.tick();
    expect(sent.map(({ event }) => event.seq)).toEqual([0, 1]);
    await log.tick();
    expect(sent).toHaveLength(2);
  });

  it("訪問が使えないと言われたら、捨てて記録をやめる", async () => {
    const log = recorder();
    log.setVisible(see("work"));
    await settle();
    answer = () => Promise.resolve("closed");
    await log.tick();
    expect(shared).toBeNull();
    answer = () => Promise.resolve("open");
    log.operate("remix", {});
    log.setVisible(see());
    await settle();
    expect(sent).toEqual([]);
  });

  it("ほかのタブでログアウトしたら、続きを次の人の訪問に混ぜない", async () => {
    const log = recorder();
    log.setVisible(see("work"));
    await settle();
    await log.tick();
    const before = sent.length;
    shared = null;
    await log.tick();
    log.operate("remix", {});
    log.setVisible(see());
    await settle();
    expect(sent).toHaveLength(before);
    expect(shared).toBeNull();
  });

  it("訪問を始められなければ、何も送らない", async () => {
    const log = recorder({ ...store, acquire: () => Promise.resolve(null) });
    log.setVisible(see("work"));
    await settle();
    log.setVisible(see());
    await settle();
    expect(sent).toEqual([]);
  });

  it("訪問が決まる前に閉じても、決まったら残りを送る", async () => {
    const log = recorder();
    log.setVisible(see("work"));
    log.setVisible(see());
    await settle();
    expect(lines()).toEqual(["0 open", "0 shown work", "0 hidden work"]);
  });
});
