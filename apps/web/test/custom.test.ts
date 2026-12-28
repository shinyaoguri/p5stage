/**
 * エディタに当てる本人の CSS とスクリプト (#491 / ADR 0073 決定 2)。
 *
 * - 保存とファイルの中身は、壊れていてもスクリプトが無効の側に倒れる
 * - 複数のタブで書いても、互いの変えていない項目を戻さない
 * - セーフモードの URL は、開いている作品の指定を残す
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { isSafeMode, safeModeUrl } from "../src/lib/sketches/safe-mode";
import {
  EMPTY_CUSTOM,
  exportCustom,
  importCustom,
  sanitizeCustom,
  type EditorCustom,
} from "../src/scripts/custom/custom";
import { CustomSaver, loadCustom } from "../src/scripts/custom/custom-store";
import {
  DEFAULT_SETTINGS,
  withSetting,
} from "../src/scripts/settings/settings";
import type { SettingsChannel } from "../src/scripts/settings/settings-store";
import type { Store } from "../src/scripts/storage/idb-store";

const enabled: EditorCustom = {
  css: "#editor { color: red; }",
  script: "document.title = 'x';",
  scriptEnabled: true,
  scriptAcknowledged: true,
};

describe("保存した値", () => {
  it("形の崩れた値は、何も当てない側に倒す", () => {
    for (const value of [undefined, null, "x", 1, []])
      expect(sanitizeCustom(value)).toEqual(EMPTY_CUSTOM);
    expect(
      sanitizeCustom({ css: 1, script: {}, scriptEnabled: "true" })
    ).toEqual(EMPTY_CUSTOM);
  });

  it("警告を読んでいなければ、有効と書いてあっても動かさない", () => {
    expect(sanitizeCustom(enabled)).toEqual(enabled);
    expect(
      sanitizeCustom({ ...enabled, scriptAcknowledged: undefined })
        .scriptEnabled
    ).toBe(false);
  });
});

describe("書き出しと読み込み", () => {
  const settings = withSetting(DEFAULT_SETTINGS, "fontSize", 21);

  it("設定・CSS・スクリプトが戻り、スクリプトは無効で入る", () => {
    expect(importCustom(exportCustom(settings, enabled))).toEqual({
      settings,
      custom: {
        ...enabled,
        scriptEnabled: false,
        scriptAcknowledged: false,
      },
    });
  });

  it("ファイルに有効と書いてあっても、無効で入る", () => {
    const forged = {
      ...(JSON.parse(exportCustom(settings, enabled)) as object),
      scriptEnabled: true,
      scriptAcknowledged: true,
    };
    const imported = importCustom(JSON.stringify(forged));
    expect(imported?.custom.scriptEnabled).toBe(false);
    expect(imported?.custom.scriptAcknowledged).toBe(false);
  });

  it("ほかのファイルは受け取らない", () => {
    for (const text of ["", "{", "null", "[]", "{}", '{"css":"a"}'])
      expect(importCustom(text)).toBeNull();
    expect(
      importCustom('{"format":"p5stage-editor","version":2,"css":"a"}')
    ).toBeNull();
  });
});

describe("保存", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup() {
    const values = new Map<string, unknown>();
    let failing = false;
    const store: Pick<Store<unknown>, "get" | "put"> = {
      get: async (key) => values.get(key),
      put: async (key, value) => {
        if (failing) throw new Error("書けない");
        values.set(key, value);
      },
    };
    const listeners: (() => void)[] = [];
    /** 送った本人には届かない BroadcastChannel の代役。 */
    const channel = (): SettingsChannel => {
      let own: (() => void) | null = null;
      return {
        postMessage: () =>
          listeners.filter((l) => l !== own).forEach((l) => l()),
        addEventListener: (_type, listener) => {
          own = listener;
          listeners.push(listener);
        },
      };
    };
    const open = () => {
      const seen: EditorCustom[] = [];
      const saver = new CustomSaver({
        store: store as Store<unknown>,
        channel: channel(),
        onExternalChange: (next) => seen.push(next),
      });
      return { saver, seen };
    };
    return {
      open,
      load: () => loadCustom(store as Store<unknown>),
      fail: (value: boolean) => {
        failing = value;
      },
    };
  }

  it("別のタブが変えた項目を戻さず、変わったことを知らせる", async () => {
    const { open, load } = setup();
    const a = open();
    const b = open();
    a.saver.save({ css: "a" });
    await a.saver.flush();
    b.saver.save({ script: "b" });
    await b.saver.flush();
    await a.saver.flush();
    expect(await load()).toEqual({ ...EMPTY_CUSTOM, css: "a", script: "b" });
    expect(a.seen.at(-1)).toEqual({ ...EMPTY_CUSTOM, css: "a", script: "b" });
  });

  it("知らせを受けても、まだ書いていない自分の変更を残す", async () => {
    const { open } = setup();
    const a = open();
    const b = open();
    a.saver.save({ css: "打っている途中" });
    b.saver.save({ css: "b", script: "b" });
    await b.saver.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(a.seen.at(-1)).toMatchObject({
      css: "打っている途中",
      script: "b",
    });
  });

  it("続けて打った分は 1 回にまとめ、書けなかった分は次に持ち越す", async () => {
    const { open, load, fail } = setup();
    const { saver } = open();
    fail(true);
    saver.save({ css: "a" });
    saver.save({ css: "ab" });
    await vi.advanceTimersByTimeAsync(300);
    expect((await load()).css).toBe("");
    fail(false);
    saver.save({ script: "s" });
    await vi.advanceTimersByTimeAsync(300);
    expect(await load()).toEqual({ ...EMPTY_CUSTOM, css: "ab", script: "s" });
  });
});

describe("セーフモード", () => {
  it("印が付いていれば、値が無くてもセーフモード", () => {
    expect(isSafeMode("?safe")).toBe(true);
    expect(isSafeMode("?sketch=a&safe=")).toBe(true);
    expect(isSafeMode("?sketch=safe")).toBe(false);
    expect(isSafeMode("")).toBe(false);
  });

  it("出入りしても、開いている作品の指定は残る", () => {
    const url = "https://p5stage.org/ja/edit?sketch=abc";
    const safe = safeModeUrl(url, true);
    expect(isSafeMode(new URL(safe).search)).toBe(true);
    expect(new URL(safe).searchParams.get("sketch")).toBe("abc");
    expect(safeModeUrl(safe, false)).toBe(url);
  });
});
