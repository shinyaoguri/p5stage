import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  RESCUE_KEY,
  SettingsSaver,
  loadSettings,
  type RescueStorage,
} from "../src/scripts/settings/settings-store";
import {
  DEFAULT_SETTINGS,
  withSetting,
} from "../src/scripts/settings/settings";
import type { Store } from "../src/scripts/storage/idb-store";

/**
 * IndexedDB の代役。put を `release()` まで着地させないことができる
 * (ページの破棄が書き込みの着地より先に来る状況を作るため)。
 */
function createFakeStore() {
  const values = new Map<string, unknown>();
  let blocks: (() => void)[] = [];
  let holding = false;
  let failing = false;

  const store: Store<unknown> = {
    async get(key) {
      if (failing) throw new Error("読めない");
      return values.get(key);
    },
    async put(key, value) {
      if (holding) await new Promise<void>((resolve) => blocks.push(resolve));
      if (failing) throw new Error("書けない");
      values.set(key, value);
    },
    async delete(key) {
      values.delete(key);
    },
    async entries() {
      return [...values.entries()];
    },
  };

  return {
    store,
    values,
    hold() {
      holding = true;
    },
    fail() {
      failing = true;
    },
    /** 止めていた put を古い順に 1 つ着地させる。 */
    async releaseOne() {
      blocks.shift()?.();
      await Promise.resolve();
      await Promise.resolve();
    },
    async releaseAll() {
      holding = false;
      const pending = blocks;
      blocks = [];
      for (const resolve of pending) resolve();
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

function createFakeRescue() {
  const items = new Map<string, string>();
  const rescue: RescueStorage = {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      items.set(key, value);
    },
    removeItem: (key) => {
      items.delete(key);
    },
  };
  return { rescue, items };
}

const withFontSize = (fontSize: number) =>
  withSetting(DEFAULT_SETTINGS, "fontSize", fontSize);

describe("SettingsSaver の逃がし (#26)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("書き込みが着地していなければ逃がし、次の起動でそれを採る", async () => {
    const fake = createFakeStore();
    const { rescue, items } = createFakeRescue();
    const saver = new SettingsSaver({ store: fake.store, rescue });

    saver.save(withFontSize(28));
    // 離脱間際: flush は始まるが、着地する前にページが破棄される。
    fake.hold();
    void saver.flush();
    saver.rescue();

    expect(items.has(RESCUE_KEY)).toBe(true);
    expect(fake.values.size).toBe(0);

    // 次の起動。飛んでいた書き込みはページと一緒に失われたので、IndexedDB は空。
    const next = createFakeStore();
    const loaded = await loadSettings({ store: next.store, rescue });
    expect(loaded.fontSize).toBe(28);
  });

  it("読み出した後は IndexedDB へ書き戻し、逃がし先を消す", async () => {
    const fake = createFakeStore();
    const { rescue, items } = createFakeRescue();
    items.set(RESCUE_KEY, JSON.stringify(withFontSize(20)));
    fake.values.set("editor", withFontSize(16));

    const loaded = await loadSettings({ store: fake.store, rescue });

    expect(loaded.fontSize).toBe(20);
    expect((fake.values.get("editor") as { fontSize: number }).fontSize).toBe(
      20
    );
    expect(items.has(RESCUE_KEY)).toBe(false);
  });

  it("書き戻せなければ逃がした分を残し、この起動ではそれで始める", async () => {
    const fake = createFakeStore();
    const { rescue, items } = createFakeRescue();
    items.set(RESCUE_KEY, JSON.stringify(withFontSize(20)));
    fake.fail();

    const loaded = await loadSettings({ store: fake.store, rescue });

    expect(loaded.fontSize).toBe(20);
    expect(items.has(RESCUE_KEY)).toBe(true);
  });

  it("壊れた値は採らずに捨てる", async () => {
    const fake = createFakeStore();
    const { rescue, items } = createFakeRescue();
    items.set(RESCUE_KEY, "{not json");
    fake.values.set("editor", withFontSize(16));

    const loaded = await loadSettings({ store: fake.store, rescue });

    expect(loaded.fontSize).toBe(16);
    expect(items.has(RESCUE_KEY)).toBe(false);
  });

  it("すべて着地済みなら逃がさない (普段の保存先は IndexedDB のまま)", async () => {
    const fake = createFakeStore();
    const { rescue, items } = createFakeRescue();
    const saver = new SettingsSaver({ store: fake.store, rescue });

    saver.save(withFontSize(28));
    await saver.flush();
    saver.rescue();

    expect(items.has(RESCUE_KEY)).toBe(false);
  });

  it("ページが生き残って着地したら、逃がした分を消す", async () => {
    // タブを隠しただけ (visibilitychange) なら、ページはその後も動き続ける。
    // 逃がした分を残すと、その後に変えた設定より古い値を次の起動で採ってしまう。
    const fake = createFakeStore();
    const { rescue, items } = createFakeRescue();
    const saver = new SettingsSaver({ store: fake.store, rescue });

    saver.save(withFontSize(28));
    fake.hold();
    const flushed = saver.flush();
    saver.rescue();
    expect(items.has(RESCUE_KEY)).toBe(true);

    await fake.releaseAll();
    await flushed;
    expect(items.has(RESCUE_KEY)).toBe(false);
  });

  it("古い書き込みが後から着地しても、より新しい値を逃がした分は消さない", async () => {
    const fake = createFakeStore();
    const { rescue, items } = createFakeRescue();
    const saver = new SettingsSaver({ store: fake.store, rescue });
    fake.hold();

    // 1 つ目の書き込みが飛んでいる間に、もう 1 度変えて離脱する。
    saver.save(withFontSize(20));
    const first = saver.flush();
    saver.save(withFontSize(28));
    void saver.flush();
    saver.rescue();

    // 古い方 (20) だけが着地する。
    await fake.releaseOne();
    await first;

    const stored = items.get(RESCUE_KEY);
    expect(stored).toBeDefined();
    expect((JSON.parse(stored!) as { fontSize: number }).fontSize).toBe(28);
  });

  it("逃がし先が使えない環境でも投げない", () => {
    const fake = createFakeStore();
    const throwing: RescueStorage = {
      getItem: () => {
        throw new Error("使えない");
      },
      setItem: () => {
        throw new Error("使えない");
      },
      removeItem: () => {
        throw new Error("使えない");
      },
    };
    const saver = new SettingsSaver({ store: fake.store, rescue: throwing });
    fake.hold();
    saver.save(withFontSize(28));
    void saver.flush();

    expect(() => saver.rescue()).not.toThrow();
  });
});
