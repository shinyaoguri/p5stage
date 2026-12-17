import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  RESCUE_KEY,
  SettingsSaver,
  loadSettings,
  type RescueStorage,
  type SettingsChannel,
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
    async deleteIf(key, doomed) {
      const value = values.get(key);
      if (value === undefined || !doomed(value)) return false;
      values.delete(key);
      return true;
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
    recover() {
      failing = false;
    },
    /** 止めていた put を古い順に 1 つ着地させる。 */
    async releaseOne() {
      // 書き込みは読んでから put する。put が止まるところまで進むのを待つ。
      for (let i = 0; i < 10 && blocks.length === 0; i += 1) {
        await Promise.resolve();
      }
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

/**
 * BroadcastChannel の代役。同じ名前の通り道を開いた**他の**端へだけ届ける
 * (本物も、送った端自身には届けない)。
 */
function createFakeBus() {
  const ends: (() => void)[][] = [];
  return {
    open(): SettingsChannel {
      const listeners: (() => void)[] = [];
      ends.push(listeners);
      return {
        postMessage() {
          for (const other of ends) {
            if (other === listeners) continue;
            for (const listener of other) listener();
          }
        },
        addEventListener(_type, listener) {
          listeners.push(listener);
        },
      };
    },
  };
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
    const saver = new SettingsSaver({
      store: fake.store,
      rescue,
      channel: null,
    });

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
    const saver = new SettingsSaver({
      store: fake.store,
      rescue,
      channel: null,
    });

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
    const saver = new SettingsSaver({
      store: fake.store,
      rescue,
      channel: null,
    });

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
    const saver = new SettingsSaver({
      store: fake.store,
      rescue,
      channel: null,
    });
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
    const saver = new SettingsSaver({
      store: fake.store,
      rescue: throwing,
      channel: null,
    });
    fake.hold();
    saver.save(withFontSize(28));
    void saver.flush();

    expect(() => saver.rescue()).not.toThrow();
  });
});

describe("複数のタブ (#738)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // どちらのタブも既定の設定で開いた後に、別々の項目を変える。
  const pointerOff = withSetting(DEFAULT_SETTINGS, "pointerToSketch", false);

  it("2 つのタブで別々の項目を変えても、両方の変更が残る (知らせが届かなくても)", async () => {
    // BroadcastChannel が無い環境。他のタブの変更は画面に写らないが、書くときに
    // 最新の値へ重ねるので、戻しはしない。
    const fake = createFakeStore();
    const a = new SettingsSaver({ store: fake.store, channel: null });
    const b = new SettingsSaver({ store: fake.store, channel: null });

    a.save(withFontSize(20));
    await a.flush();
    // b は a の変更を知らない (画面に出ているのは開いたときの値) まま、別の項目を変える。
    b.save(pointerOff);
    await b.flush();

    const stored = fake.values.get("editor") as {
      fontSize: number;
      pointerToSketch: boolean;
    };
    expect(stored.fontSize).toBe(20);
    expect(stored.pointerToSketch).toBe(false);
  });

  it("一方のタブで変えた設定が、もう一方のタブに写る", async () => {
    const fake = createFakeStore();
    const bus = createFakeBus();
    const seenByA = vi.fn();
    const seenByB = vi.fn();
    const a = new SettingsSaver({
      store: fake.store,
      channel: bus.open(),
      onExternalChange: seenByA,
    });
    const b = new SettingsSaver({
      store: fake.store,
      channel: bus.open(),
      onExternalChange: seenByB,
    });

    a.save(withFontSize(20));
    await a.flush();
    // 読み直しは b の順番待ちに積まれている。flush() はそれが終わるまで待つ。
    await b.flush();

    expect(seenByB).toHaveBeenCalledTimes(1);
    expect(seenByB.mock.calls[0]![0]).toMatchObject({ fontSize: 20 });
    // 書いた側には届かない。
    expect(seenByA).not.toHaveBeenCalled();
  });

  it("写す値には、まだ書いていない自分の変更が残る", async () => {
    const fake = createFakeStore();
    const bus = createFakeBus();
    const seenByB = vi.fn();
    const a = new SettingsSaver({ store: fake.store, channel: bus.open() });
    const b = new SettingsSaver({
      store: fake.store,
      channel: bus.open(),
      onExternalChange: seenByB,
    });

    b.save(pointerOff);
    a.save(withFontSize(20));
    await a.flush();
    // b の読み直しは順番待ちの先頭。b の書き込みはその後ろで、読み直しの時点では
    // まだ着地していない。
    await b.flush();

    expect(seenByB).toHaveBeenCalledTimes(1);
    expect(seenByB.mock.calls[0]![0]).toMatchObject({
      fontSize: 20,
      pointerToSketch: false,
    });
    expect(fake.values.get("editor")).toMatchObject({
      fontSize: 20,
      pointerToSketch: false,
    });
  });

  it("写した値を save に戻しても書き直さない (タブの間で行き来しない)", async () => {
    const fake = createFakeStore();
    const bus = createFakeBus();
    const put = vi.spyOn(fake.store, "put");
    const a = new SettingsSaver({ store: fake.store, channel: bus.open() });
    const b: SettingsSaver = new SettingsSaver({
      store: fake.store,
      channel: bus.open(),
      // 画面へ写す側は、パネルの外からの変更と同じ道 (updateSettings) を通る。
      onExternalChange: (next) => b.save(next),
    });

    a.save(withFontSize(20));
    await a.flush();
    await b.flush();
    vi.runAllTimers();
    await b.flush();

    expect(put).toHaveBeenCalledTimes(1);
  });

  it("書けなかった変更は捨てず、次の書き込みに持ち越す", async () => {
    const fake = createFakeStore();
    const saver = new SettingsSaver({ store: fake.store, channel: null });

    saver.save(withFontSize(20));
    fake.fail();
    await saver.flush();
    expect(fake.values.size).toBe(0);

    fake.recover();
    saver.save(withSetting(withFontSize(20), "pointerToSketch", false));
    await saver.flush();

    expect(fake.values.get("editor")).toMatchObject({
      fontSize: 20,
      pointerToSketch: false,
    });
  });

  it("離脱間際に逃がすのは着地していない項目だけで、次の起動で最新の値に重ねる", async () => {
    const fake = createFakeStore();
    const { rescue, items } = createFakeRescue();
    const a = new SettingsSaver({ store: fake.store, rescue, channel: null });
    const b = new SettingsSaver({ store: fake.store, rescue, channel: null });

    // b が変えて書けた後に、a が別の項目を変えて書き込みの着地前に離れる。
    b.save(pointerOff);
    await b.flush();
    a.save(withFontSize(20));
    fake.hold();
    void a.flush();
    a.rescue();

    expect(JSON.parse(items.get(RESCUE_KEY)!)).toEqual({ fontSize: 20 });
    // 次の起動。a の書き込みはページと一緒に失われ、IndexedDB には b の分だけが残る。
    const next = createFakeStore();
    for (const [key, value] of fake.values) next.values.set(key, value);
    const loaded = await loadSettings({ store: next.store, rescue });
    expect(loaded.fontSize).toBe(20);
    expect(loaded.pointerToSketch).toBe(false);
  });

  it("写す先が投げても、その後の書き込みは止まらない", async () => {
    const fake = createFakeStore();
    const bus = createFakeBus();
    const a = new SettingsSaver({ store: fake.store, channel: bus.open() });
    const b = new SettingsSaver({
      store: fake.store,
      channel: bus.open(),
      onExternalChange: () => {
        throw new Error("写せない");
      },
    });

    a.save(withFontSize(20));
    await a.flush();
    await b.flush();
    // 写すのに失敗した後も、b は書ける。
    b.save(withSetting(withFontSize(20), "pointerToSketch", false));
    await b.flush();

    expect(fake.values.get("editor")).toMatchObject({
      fontSize: 20,
      pointerToSketch: false,
    });
    // 投げ直した失敗は順番待ちの外 (タイマー) に出る。ここで拾って確かめる。
    expect(() => vi.runAllTimers()).toThrow("写せない");
  });
});
