/**
 * エディタの設定を、アカウントを通して端末の間で揃える (#1571 / ADR 1571)。
 *
 * サーバーの代わりに、実際の SQL を当てたデータベースへ直に書く。2 台を並べて、片方で変えたものが
 * もう片方でどう見えるかを確かめる。
 */

import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  loadAccountSettings,
  MAX_ACCOUNT_SETTINGS_LENGTH,
  parseSettingsPatch,
  patchAccountSettings,
} from "../src/lib/users/editor-settings";
import type { EditorSettings } from "../src/scripts/settings/definitions";
import { DEFAULT_SETTINGS } from "../src/scripts/settings/settings";
import type { RescueStorage } from "../src/scripts/settings/settings-store";
import {
  restoreSettings,
  SettingsSync,
  UNSENT_KEY,
} from "../src/scripts/settings/settings-sync";

import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const AUTHOR = 1;
const OTHER = 2;

let sqlite: DatabaseSync;
let db: D1Database;

beforeEach(() => {
  vi.useFakeTimers();
  sqlite = migratedSqlite();
  db = asD1(sqlite);
  for (const id of [AUTHOR, OTHER])
    sqlite
      .prepare(
        `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
         VALUES (?, ?, NULL, 0, 0)`
      )
      .run(id, `user${id}`);
});

afterEach(() => {
  vi.useRealTimers();
});

/** 端末 1 台。`open` がエディタを開くこと、`change` がパネルで変えること。 */
function device(initial: Partial<EditorSettings> = {}) {
  const items = new Map<string, string>();
  const storage: RescueStorage = {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
  const self = {
    settings: { ...DEFAULT_SETTINGS, ...initial } as EditorSettings,
    user: AUTHOR as number | null,
    online: true,
    sends: 0,
    items,
    sync: null as unknown as SettingsSync,
    async open() {
      self.sync = new SettingsSync({
        initial: self.settings,
        storage,
        onApply: (next) => {
          self.settings = next;
        },
        load: async () => {
          if (!self.online) throw new Error("届かない");
          return self.user === null
            ? null
            : {
                userId: self.user,
                settings: await loadAccountSettings(db, self.user),
              };
        },
        send: async (patch) => {
          if (!self.online || self.user === null) return false;
          self.sends += 1;
          const parsed = parseSettingsPatch(JSON.parse(JSON.stringify(patch)));
          return parsed !== null && patchAccountSettings(db, self.user, parsed);
        },
      });
      await self.sync.start();
    },
    change(patch: Partial<EditorSettings>) {
      self.settings = { ...self.settings, ...patch };
      self.sync.save(self.settings);
    },
    settle: () => vi.advanceTimersByTimeAsync(5000),
  };
  return self;
}

describe("端末の間で揃える", () => {
  it("使っていた設定が最初の値になり、2 台目に効く。分割の比率は端末ごとに残す", async () => {
    const first = device({ fontSize: 24, splitRatio: 0.7, layout: "split" });
    await first.open();
    const second = device({ fontSize: 13, lineHeight: 2, splitRatio: 0.4 });
    await second.open();
    expect(second.settings).toEqual({
      ...DEFAULT_SETTINGS,
      fontSize: 24,
      splitRatio: 0.4,
    });
  });

  it("変えた項目だけをまとめて送り、別の項目を変えた 2 台が消し合わない", async () => {
    const first = device();
    const second = device();
    await first.open();
    await second.open();
    for (const fontSize of [18, 19, 20]) first.change({ fontSize });
    second.change({ lineHeight: 2 });
    await first.settle();
    await second.settle();
    expect(first.sends).toBe(1);
    expect(await loadAccountSettings(db, AUTHOR)).toEqual({
      fontSize: 20,
      lineHeight: 2,
    });
  });

  it("既定に戻すと、ほかの端末でも既定に戻る", async () => {
    const first = device({ fontSize: 24 });
    const second = device();
    await first.open();
    await second.open();
    first.change({ fontSize: DEFAULT_SETTINGS.fontSize });
    await first.settle();
    expect(await loadAccountSettings(db, AUTHOR)).toEqual({});
    await second.open();
    expect(second.settings).toEqual(DEFAULT_SETTINGS);
  });

  it("届かない間に変えた項目は、次に開いたとき古い値で戻さずに送る", async () => {
    const first = device({ fontSize: 24, lineHeight: 2 });
    await first.open();
    first.online = false;
    first.change({ fontSize: 30 });
    await first.settle();
    await first.open();
    first.change({ letterSpacing: 1 });

    const second = device();
    await second.open();
    second.change({ lineHeight: 1.2 });
    await second.settle();

    first.online = true;
    await first.open();
    expect(first.settings).toMatchObject({ fontSize: 30, lineHeight: 1.2 });
    expect(await loadAccountSettings(db, AUTHOR)).toEqual({
      fontSize: 30,
      lineHeight: 1.2,
      letterSpacing: 1,
    });
  });

  it("変えてすぐ離れても、待たずに送る", async () => {
    const first = device();
    await first.open();
    first.change({ fontSize: 30 });
    first.sync.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(await loadAccountSettings(db, AUTHOR)).toEqual({ fontSize: 30 });
  });

  it("ほかのタブから受けた値は送り直さない", async () => {
    const first = device();
    await first.open();
    const next = { ...DEFAULT_SETTINGS, fontSize: 30 };
    first.sync.adopt(next);
    first.sync.save(next);
    await first.settle();
    expect(first.sends).toBe(0);
  });

  it("人が替わったら、前の人の値を引き継がず、送り残しも混ぜない", async () => {
    const shared = device({ fontSize: 24 });
    await shared.open();
    shared.online = false;
    shared.change({ lineHeight: 2 });
    await shared.settle();
    shared.online = true;
    shared.user = OTHER;
    await shared.open();
    expect(shared.settings).toEqual(DEFAULT_SETTINGS);
    expect(await loadAccountSettings(db, OTHER)).toBeNull();
    expect(await loadAccountSettings(db, AUTHOR)).toEqual({ fontSize: 24 });
  });

  it("ログインしていなければ送らず、その間の変更を前の人のものにしない", async () => {
    const shared = device({ fontSize: 24 });
    await shared.open();
    const kept = shared.items.get(UNSENT_KEY);
    shared.user = null;
    await shared.open();
    shared.change({ fontSize: 40 });
    await shared.settle();
    expect(shared.items.get(UNSENT_KEY)).toBe(kept);
    shared.user = AUTHOR;
    await shared.open();
    expect(shared.settings.fontSize).toBe(24);
  });

  it("壊れた値は既定に倒し、ほかの項目は活かす", async () => {
    await patchAccountSettings(db, AUTHOR, {
      fontSize: "大きく",
      lineHeight: 2,
      textShadowBlur: 3,
      unknownKey: true,
    });
    const first = device({ fontSize: 24 });
    await first.open();
    expect(first.settings).toEqual({
      ...DEFAULT_SETTINGS,
      lineHeight: 2,
      textShadowBlur: 3,
    });
  });
});

describe("アカウントに置く形", () => {
  it("項目名と値の形が違う本文は断る", () => {
    expect(parseSettingsPatch({ fontSize: 12, layout: null })).not.toBeNull();
    for (const body of [
      null,
      [],
      "x",
      { "a.b": 1 },
      { __proto: 1 },
      { fontSize: { nested: 1 } },
      { fontFamily: "x".repeat(257) },
    ])
      expect(parseSettingsPatch(body)).toBeNull();
  });

  it("項目を増やし続けても、上限を超えては書かない", async () => {
    const many = (prefix: string) =>
      Object.fromEntries(
        Array.from({ length: 25 }, (_, i) => [`${prefix}${i}`, "x".repeat(256)])
      );
    expect(await patchAccountSettings(db, AUTHOR, many("a"))).toBe(true);
    expect(await patchAccountSettings(db, AUTHOR, many("b"))).toBe(false);
    expect(
      JSON.stringify(await loadAccountSettings(db, AUTHOR)).length
    ).toBeLessThanOrEqual(MAX_ACCOUNT_SETTINGS_LENGTH);
  });
});

describe("backstage の editor.json とつなぐ (#1585)", () => {
  it("つないだ作品を、設定と一緒にほかの端末へ伝える", async () => {
    const first = device({ fontSize: 24 });
    expect(first.sync?.linkedId).toBeUndefined();
    await first.open();
    expect(first.sync.linkedId).toBeNull();
    first.online = false;
    first.sync.link("mine");
    await first.settle();
    // 届かなかった分は、次に送るときに一緒に送る。
    first.online = true;
    first.change({ lineHeight: 2 });
    await first.settle();
    const second = device();
    await second.open();
    expect(second.sync.linkedId).toBe("mine");
    expect(second.settings).toMatchObject({ fontSize: 24, lineHeight: 2 });
  });

  it("古い版に戻すと、つないだ作品のときだけ設定も戻る", async () => {
    const editor = device({ fontSize: 24, folding: true });
    await editor.open();
    editor.sync.link("mine");
    await editor.settle();
    const restore = (id: string, file?: string) =>
      restoreSettings(
        id,
        file,
        async () => ({
          userId: AUTHOR,
          settings: await loadAccountSettings(db, AUTHOR),
        }),
        async (patch) => patchAccountSettings(db, AUTHOR, patch as never)
      );
    const before = await loadAccountSettings(db, AUTHOR);
    await restore("another", '{ "fontSize": 30 }');
    await restore("mine");
    await restore("mine", '{ "fontSize": ');
    expect(await loadAccountSettings(db, AUTHOR)).toEqual(before);
    await restore("mine", '{ "fontSize": 30 }');
    expect(await loadAccountSettings(db, AUTHOR)).toEqual({
      backstage: "mine",
      fontSize: 30,
    });
  });
});
