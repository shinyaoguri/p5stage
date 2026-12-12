import { describe, expect, it } from "vitest";

import {
  DraftLock,
  draftLockName,
  heldDraftKeys,
  type LockManagerLike,
} from "../src/scripts/draft/draft-lock";

/**
 * `navigator.locks` の代役。タブをまたいだ 1 つのロック表を共有し、排他と共有の
 * 取り合いだけを再現する (待ち行列は持たない — `ifAvailable` しか使わないため)。
 */
function createLockTable() {
  const held = new Map<string, { mode: string; count: number }>();
  const manager: LockManagerLike = {
    async request(name, options, callback) {
      const current = held.get(name);
      const available =
        current === undefined ||
        (current.mode === "shared" && options.mode === "shared");
      if (!available) return callback(null);
      held.set(name, {
        mode: options.mode,
        count: (current?.count ?? 0) + 1,
      });
      try {
        await callback({ name, mode: options.mode });
      } finally {
        const after = held.get(name);
        if (after !== undefined) {
          if (after.count <= 1) held.delete(name);
          else held.set(name, { ...after, count: after.count - 1 });
        }
      }
    },
    async query() {
      return { held: [...held.keys()].map((name) => ({ name })) };
    },
  };
  return { manager, held };
}

describe("下書きの置き場のロック (ADR 0113 決定 2)", () => {
  it("新規の置き場は 1 つのタブだけが握れ、放せば別のタブが握れる", async () => {
    const table = createLockTable();
    const tabA = new DraftLock(table.manager);
    const tabB = new DraftLock(table.manager);

    expect(await tabA.hold("new:N1", "exclusive")).toBe(true);
    expect(await tabB.hold("new:N1", "exclusive")).toBe(false);
    expect(tabB.key).toBeNull();

    tabA.release();
    await Promise.resolve();
    expect(await tabB.hold("new:N1", "exclusive")).toBe(true);
  });

  it("作品の置き場は 2 つ目のタブでも断らない", async () => {
    const table = createLockTable();
    const tabA = new DraftLock(table.manager);
    const tabB = new DraftLock(table.manager);

    expect(await tabA.hold("sketch:AAAAAAAAAAAAAAAA", "shared")).toBe(true);
    expect(await tabB.hold("sketch:AAAAAAAAAAAAAAAA", "shared")).toBe(true);
  });

  it("握り替えると前の置き場を放す", async () => {
    const table = createLockTable();
    const tab = new DraftLock(table.manager);

    await tab.hold("new:N1", "exclusive");
    await tab.hold("sketch:AAAAAAAAAAAAAAAA", "shared");
    await Promise.resolve();

    expect(tab.key).toBe("sketch:AAAAAAAAAAAAAAAA");
    expect(await heldDraftKeys(table.manager)).toEqual(
      new Set(["sketch:AAAAAAAAAAAAAAAA"])
    );
  });

  it("握られている置き場のキーを、下書き以外のロックを除いて返す", async () => {
    const table = createLockTable();
    await new DraftLock(table.manager).hold("new:N1", "exclusive");
    table.held.set("unrelated", { mode: "exclusive", count: 1 });

    expect(await heldDraftKeys(table.manager)).toEqual(new Set(["new:N1"]));
    expect(draftLockName("new:N1")).toBe("p5stage-draft:new:N1");
  });

  it("Web Locks が無い・使えない環境では握るのを常に通し、誰も握っていないとみなす", async () => {
    // 編集は止めない (ADR 0113 より前の振る舞いへ倒れる)。
    const none = new DraftLock(null);
    expect(await none.hold("new:N1", "exclusive")).toBe(true);
    expect(none.key).toBe("new:N1");
    expect(await heldDraftKeys(null)).toEqual(new Set());

    const broken: LockManagerLike = {
      request: () => Promise.reject(new Error("SecurityError")),
      query: () => Promise.reject(new Error("SecurityError")),
    };
    expect(await new DraftLock(broken).hold("new:N1", "exclusive")).toBe(true);
    expect(await heldDraftKeys(broken)).toEqual(new Set());
  });

  it("bfcache に入る間は放し、戻ったときに取られていれば知らせる", async () => {
    const table = createLockTable();
    const listeners = new Map<string, (event: Event) => void>();
    const page = {
      addEventListener: (type: string, listener: (event: Event) => void) => {
        listeners.set(type, listener);
      },
    } as Pick<Window, "addEventListener">;
    const lost: string[] = [];
    const tab = new DraftLock(table.manager);
    tab.followPageLifecycle(page, (key) => lost.push(key));
    await tab.hold("new:N1", "exclusive");

    const persisted = { persisted: true } as unknown as Event;
    listeners.get("pagehide")?.(persisted);
    await Promise.resolve();
    // 留守の間に別のタブが同じ置き場を開いた。
    const other = new DraftLock(table.manager);
    expect(await other.hold("new:N1", "exclusive")).toBe(true);

    listeners.get("pageshow")?.(persisted);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(lost).toEqual(["new:N1"]);
  });

  it("bfcache から戻ったとき、取られていなければ握り直す", async () => {
    const table = createLockTable();
    const listeners = new Map<string, (event: Event) => void>();
    const page = {
      addEventListener: (type: string, listener: (event: Event) => void) => {
        listeners.set(type, listener);
      },
    } as Pick<Window, "addEventListener">;
    const lost: string[] = [];
    const tab = new DraftLock(table.manager);
    tab.followPageLifecycle(page, (key) => lost.push(key));
    await tab.hold("new:N1", "exclusive");

    const persisted = { persisted: true } as unknown as Event;
    listeners.get("pagehide")?.(persisted);
    await Promise.resolve();
    expect(tab.key).toBeNull();
    listeners.get("pageshow")?.(persisted);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(lost).toEqual([]);
    expect(tab.key).toBe("new:N1");
  });
});
