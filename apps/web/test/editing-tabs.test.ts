/**
 * 同じ作品を別のタブでも編集しているかの見張り (#737)。Web Locks と BroadcastChannel を
 * タブをまたぐ偽物に差し替え、増えた・減った (知らせの無い終わり方を含む) に気付くことと、
 * 別の作品・bfcache・使えない環境で数え違えないことを見る。
 */

import { describe, expect, it } from "vitest";

import {
  EditingTabs,
  type EditingChannel,
  type EditingLocks,
} from "../src/scripts/editing-tabs";

const WORK = "AAAAAAAAAAAAAAAA";
const OTHER_WORK = "BBBBBBBBBBBBBBBB";

interface Request {
  readonly tab: number;
  readonly name: string;
  readonly mode: "exclusive" | "shared";
  readonly grant: () => void;
}

/** 1 つのブラウザ。ロックの表と声の届く先を、すべてのタブで共有する。 */
function createBrowser() {
  let held: Request[] = [];
  let waiting: Request[] = [];
  const channels = new Map<EditingChannel, { name: string; tab: number }>();

  /** 待っているものを、来た順に渡せるだけ渡す。 */
  const settle = () => {
    for (const request of [...waiting]) {
      const blocked = held.some(
        (other) =>
          other.name === request.name &&
          (other.mode === "exclusive" || request.mode === "exclusive")
      );
      if (blocked) continue;
      waiting = waiting.filter((other) => other !== request);
      held.push(request);
      request.grant();
    }
  };

  const locksOf = (tab: number): EditingLocks => ({
    request: (name, { mode, signal }, callback) =>
      new Promise((resolve, reject) => {
        const request: Request = {
          tab,
          name,
          mode,
          // 本物と同じく、握れてからコールバックが呼ばれるまでに間がある。
          grant: () =>
            void Promise.resolve()
              .then(callback)
              .then(() => {
                held = held.filter((other) => other !== request);
                settle();
                resolve(undefined);
              }),
        };
        signal.addEventListener("abort", () => {
          if (!waiting.includes(request)) return;
          waiting = waiting.filter((other) => other !== request);
          reject(new DOMException("aborted", "AbortError"));
        });
        waiting.push(request);
        settle();
      }),
    query: () => Promise.resolve({ held: held.map(({ name }) => ({ name })) }),
  });

  const openChannel = (tab: number) => (name: string) => {
    const channel: EditingChannel = {
      onmessage: null,
      postMessage: (data) => {
        for (const [other, at] of channels) {
          if (other === channel || at.name !== name) continue;
          queueMicrotask(() => {
            if (channels.has(other)) {
              other.onmessage?.({ data } as MessageEvent);
            }
          });
        }
      },
      close: () => void channels.delete(channel),
    };
    channels.set(channel, { name, tab });
    return channel;
  };

  let nextTab = 0;
  return {
    /** 待ち合わせの残り。見張りをやめたタブが残していないかを見る。 */
    waiting: () => waiting.length,
    open(sketchId: string | null) {
      const id = nextTab++;
      const changes: boolean[] = [];
      const listeners = new Map<string, (event: Event) => void>();
      const tab = new EditingTabs({
        locks: locksOf(id),
        openChannel: openChannel(id),
        onChange: (shared) => changes.push(shared),
      });
      tab.followPageLifecycle({
        addEventListener: (
          type: string,
          listener: (event: Event) => void
        ): void => void listeners.set(type, listener),
      } as Pick<Window, "addEventListener">);
      tab.follow(sketchId);
      return {
        tab,
        changes,
        shared: () => changes.at(-1) ?? false,
        page: (type: "pagehide" | "pageshow", persisted: boolean) =>
          listeners.get(type)?.({ persisted } as unknown as Event),
        /** 落ちた。本人は何もできず、ブラウザがロックを放す。 */
        crash: () => {
          held = held.filter((request) => request.tab !== id);
          waiting = waiting.filter((request) => request.tab !== id);
          for (const [channel, at] of channels) {
            if (at.tab === id) channels.delete(channel);
          }
          settle();
        },
      };
    },
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("同じ作品を編集しているタブの見張り (#737)", () => {
  it("2 つ目のタブが開くと両方に知らせ、片方が消えれば残った方から取り下げる", async () => {
    const browser = createBrowser();
    const first = browser.open(WORK);
    await flush();
    expect(first.changes).toEqual([]);

    const second = browser.open(WORK);
    await flush();
    expect(first.changes).toEqual([true]);
    expect(second.changes).toEqual([true]);

    // 別れの知らせは届かない。ロックが空いたことだけで気付く。
    second.crash();
    await flush();
    expect(first.changes).toEqual([true, false]);
  });

  it("3 つのうち 1 つが消えても、まだ 2 つあれば取り下げない", async () => {
    const browser = createBrowser();
    const tabs = [browser.open(WORK), browser.open(WORK), browser.open(WORK)];
    await flush();

    tabs[0]!.crash();
    await flush();
    expect(tabs[1]!.changes).toEqual([true]);
    expect(tabs[2]!.changes).toEqual([true]);

    tabs[1]!.crash();
    await flush();
    expect(tabs[2]!.changes).toEqual([true, false]);
  });

  it("別の作品と、保存前の新規は数えない", async () => {
    const browser = createBrowser();
    const tabs = [
      browser.open(WORK),
      browser.open(OTHER_WORK),
      browser.open(null),
      browser.open(null),
    ];
    await flush();
    expect(tabs.flatMap((tab) => tab.changes)).toEqual([]);
  });

  it("保存で作品が決まった・編集できなくなったときは、追う作品を替える", async () => {
    const browser = createBrowser();
    const first = browser.open(null);
    const second = browser.open(WORK);
    await flush();

    first.tab.follow(WORK);
    await flush();
    expect(first.shared()).toBe(true);
    expect(second.shared()).toBe(true);

    first.tab.follow(null);
    // 自分の帯は待たずに取り下げる。
    expect(first.shared()).toBe(false);
    await flush();
    expect(second.shared()).toBe(false);
    expect(browser.waiting()).toBe(0);
  });

  it("決めた直後に替えても、前の作品のタブとして残らない", async () => {
    const browser = createBrowser();
    const first = browser.open(WORK);
    first.tab.follow(null);
    await flush();
    const second = browser.open(WORK);
    await flush();
    expect(first.changes).toEqual([]);
    expect(second.changes).toEqual([]);
  });

  it("bfcache に入っている間は数えず、戻れば数え直す", async () => {
    const browser = createBrowser();
    const first = browser.open(WORK);
    const second = browser.open(WORK);
    await flush();

    second.page("pagehide", true);
    await flush();
    expect(first.shared()).toBe(false);
    expect(second.shared()).toBe(false);
    expect(browser.waiting()).toBe(0);

    second.page("pageshow", true);
    await flush();
    expect(first.shared()).toBe(true);
    expect(second.shared()).toBe(true);
  });

  it("見張っている間に pageshow が来ても、自分を 2 つに数えない", async () => {
    const browser = createBrowser();
    const first = browser.open(WORK);
    first.page("pageshow", false);
    first.page("pageshow", true);
    await flush();
    expect(first.changes).toEqual([]);
  });

  it("Web Locks や BroadcastChannel が使えない環境では、黙って知らせない", async () => {
    const changes: boolean[] = [];
    const onChange = (shared: boolean) => void changes.push(shared);
    const channel = (): EditingChannel => ({
      onmessage: null,
      postMessage: () => undefined,
      close: () => undefined,
    });
    const broken: EditingLocks = {
      request: () => Promise.reject(new Error("SecurityError")),
      query: () => Promise.reject(new Error("SecurityError")),
    };
    const tabs = [
      new EditingTabs({ locks: null, openChannel: channel, onChange }),
      new EditingTabs({ locks: broken, openChannel: channel, onChange }),
      new EditingTabs({
        locks: broken,
        openChannel: () => {
          throw new Error("SecurityError");
        },
        onChange,
      }),
    ];
    for (const tab of tabs) tab.follow(WORK);
    await flush();
    for (const tab of tabs) tab.follow(null);
    expect(changes).toEqual([]);
  });
});
