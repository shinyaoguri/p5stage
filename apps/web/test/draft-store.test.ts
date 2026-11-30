import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  cleanupDrafts,
  DraftSaver,
  loadDraft,
} from "../src/scripts/draft/draft-store";
import type { SketchDraft } from "../src/scripts/draft/draft";
import type { Store } from "../src/scripts/storage/idb-store";

const FILES = { "index.html": "<!doctype html>", "sketch.js": "// hi" };

/**
 * 保存先の代役。put / delete の順番と、書き込み中に別の操作が割り込む状況を
 * 作れるようにしてある (IndexedDB は非同期で、順序は実装が保証すべきもの)。
 */
function createFakeStore() {
  const values = new Map<string, unknown>();
  const calls: string[] = [];
  let putBlock: Promise<void> | null = null;
  let releasePut: (() => void) | null = null;
  let failing = false;

  const store: Store<unknown> = {
    async get(key) {
      if (failing) throw new Error("読めない");
      return values.get(key);
    },
    async put(key, value) {
      calls.push("put");
      if (putBlock !== null) await putBlock;
      if (failing) throw new Error("書けない");
      values.set(key, value);
    },
    async delete(key) {
      calls.push("delete");
      if (failing) throw new Error("消せない");
      values.delete(key);
    },
    async entries() {
      if (failing) throw new Error("読めない");
      return [...values.entries()];
    },
  };

  return {
    store,
    values,
    calls,
    fail() {
      failing = true;
    },
    /**
     * 以降の put だけを `release()` まで着地させない。
     * 遅い書き込みを速い削除が追い越す状況 (IndexedDB では普通に起きる) を作る。
     */
    holdPut() {
      putBlock = new Promise<void>((resolve) => {
        releasePut = resolve;
      });
    },
    release() {
      putBlock = null;
      releasePut?.();
    },
  };
}

describe("ドラフトの読み込み", () => {
  it("保存済みのものを読める", async () => {
    const fake = createFakeStore();
    fake.values.set("new", {
      files: FILES,
      activeFile: "sketch.js",
      savedAt: 5,
      sketchId: null,
      title: "calm-echo-2b9",
    });
    expect(await loadDraft(null, fake.store)).toEqual({
      files: FILES,
      activeFile: "sketch.js",
      savedAt: 5,
      sketchId: null,
      title: "calm-echo-2b9",
      baseRevision: null,
    });
  });

  it("作品ごとに持ち分け、開く作品の分だけを読む (#168)", async () => {
    const fake = createFakeStore();
    fake.values.set("sketch:AAAAAAAAAAAAAAAA", {
      files: { ...FILES, "sketch.js": "// A" },
      sketchId: "AAAAAAAAAAAAAAAA",
    });
    fake.values.set("sketch:BBBBBBBBBBBBBBBB", {
      files: { ...FILES, "sketch.js": "// B" },
      sketchId: "BBBBBBBBBBBBBBBB",
    });

    const a = await loadDraft("AAAAAAAAAAAAAAAA", fake.store);
    const b = await loadDraft("BBBBBBBBBBBBBBBB", fake.store);
    expect(a?.files["sketch.js"]).toBe("// A");
    expect(b?.files["sketch.js"]).toBe("// B");
    // 新規の 1 枚はまだ無い。
    expect(await loadDraft(null, fake.store)).toBeNull();
  });

  it("キーと中身の作品が食い違うものは採らない", async () => {
    // 別の作品の中身として復元すると、そのまま保存したときに上書きしてしまう。
    const fake = createFakeStore();
    fake.values.set("sketch:AAAAAAAAAAAAAAAA", {
      files: FILES,
      sketchId: "BBBBBBBBBBBBBBBB",
    });
    expect(await loadDraft("AAAAAAAAAAAAAAAA", fake.store)).toBeNull();
  });

  it("古い形 (current の 1 本) は作品のキーへ一度だけ移す", async () => {
    const fake = createFakeStore();
    fake.values.set("current", {
      files: FILES,
      activeFile: "sketch.js",
      savedAt: 5,
      sketchId: "AAAAAAAAAAAAAAAA",
      title: "calm-echo-2b9",
    });

    // 別の作品を開いても移しは起きる (どの作品を開いたかに関係なく、起動時に一度)。
    expect(await loadDraft(null, fake.store)).toBeNull();
    expect(fake.values.has("current")).toBe(false);
    expect(
      (fake.values.get("sketch:AAAAAAAAAAAAAAAA") as SketchDraft).title
    ).toBe("calm-echo-2b9");
    expect((await loadDraft("AAAAAAAAAAAAAAAA", fake.store))?.files).toEqual(
      FILES
    );
  });

  it("移す先に新しい形の下書きがあれば、そちらを残す", async () => {
    const fake = createFakeStore();
    fake.values.set("current", { files: FILES, sketchId: null, title: "old" });
    fake.values.set("new", { files: FILES, sketchId: null, title: "newer" });

    expect((await loadDraft(null, fake.store))?.title).toBe("newer");
    expect(fake.values.has("current")).toBe(false);
  });

  it("読めない古い形は移さずに消す", async () => {
    const fake = createFakeStore();
    fake.values.set("current", { files: "壊れている" });

    expect(await loadDraft(null, fake.store)).toBeNull();
    expect(fake.values.has("current")).toBe(false);
    expect(fake.values.has("new")).toBe(false);
  });

  it("読めない環境でも投げずに null を返す", async () => {
    const fake = createFakeStore();
    fake.fail();
    expect(await loadDraft(null, fake.store)).toBeNull();
  });
});

describe("ドラフトの保存", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("打鍵が止まってから 1 度だけ書く", async () => {
    const fake = createFakeStore();
    const saver = new DraftSaver({ store: fake.store });

    saver.save({ ...FILES, "sketch.js": "1" }, "sketch.js");
    await vi.advanceTimersByTimeAsync(300);
    saver.save({ ...FILES, "sketch.js": "12" }, "sketch.js");
    await vi.advanceTimersByTimeAsync(600);
    expect(fake.calls).toEqual([]);

    await vi.advanceTimersByTimeAsync(100);
    expect(fake.calls).toEqual(["put"]);
    expect((fake.values.get("new") as SketchDraft).files["sketch.js"]).toBe(
      "12"
    );
  });

  it("作品 ID と名前も一緒に書く", async () => {
    const fake = createFakeStore();
    const saver = new DraftSaver({ store: fake.store });

    // 保存前の作品の名前はここにしか置き場が無い (#41 の 3)。落とすと、リロードの
    // たびに別の名前が振られて別の作品に見える。
    saver.save(FILES, "sketch.js", {
      sketchId: "AAAAAAAAAAAAAAAA",
      title: "misty-dune-4kz",
    });
    await vi.advanceTimersByTimeAsync(700);

    // 置き場のキーも作品で分ける (#168)。
    const written = fake.values.get("sketch:AAAAAAAAAAAAAAAA") as SketchDraft;
    expect(written.sketchId).toBe("AAAAAAAAAAAAAAAA");
    expect(written.title).toBe("misty-dune-4kz");
  });

  it("付随情報を渡さなければ null で書く", async () => {
    const fake = createFakeStore();
    const saver = new DraftSaver({ store: fake.store });

    saver.save(FILES, "sketch.js");
    await vi.advanceTimersByTimeAsync(700);

    const written = fake.values.get("new") as SketchDraft;
    expect(written.sketchId).toBeNull();
    expect(written.title).toBeNull();
  });

  it("打鍵が続いていても最長の待ち時間で一度書く", async () => {
    const fake = createFakeStore();
    const saver = new DraftSaver({ store: fake.store });

    // 間引きの期限だけだと、書き続けている人ほど保存されないことになる。
    for (let i = 0; i < 20; i += 1) {
      saver.save({ ...FILES, "sketch.js": `${i}` }, "sketch.js");
      await vi.advanceTimersByTimeAsync(200);
    }

    expect(fake.calls).toEqual(["put"]);
    const saved = fake.values.get("new") as SketchDraft;
    // 3000ms 時点までに届いていた内容が書かれている (途中の姿でよい)。
    expect(saved.files["sketch.js"]).toBe("14");
  });

  it("最長の待ち時間は書くたびに引き直す", async () => {
    const fake = createFakeStore();
    const saver = new DraftSaver({ store: fake.store });

    saver.save(FILES, "sketch.js");
    await vi.advanceTimersByTimeAsync(700);
    expect(fake.calls).toEqual(["put"]);

    saver.save({ ...FILES, "sketch.js": "next" }, "sketch.js");
    await vi.advanceTimersByTimeAsync(700);
    expect(fake.calls).toEqual(["put", "put"]);
  });

  it("flush は予約を待たずに書き、予約が無ければ何もしない", async () => {
    const fake = createFakeStore();
    const saver = new DraftSaver({ store: fake.store });

    saver.save(FILES, "index.html");
    await saver.flush();
    expect(fake.calls).toEqual(["put"]);

    await saver.flush();
    expect(fake.calls).toEqual(["put"]);

    // 予約は flush で消えているので、後から期限が来ても二重に書かない。
    await vi.advanceTimersByTimeAsync(5000);
    expect(fake.calls).toEqual(["put"]);
  });

  it("保存できなくても投げず、次の変更でまた試みる", async () => {
    const fake = createFakeStore();
    fake.fail();
    const onError = vi.fn();
    const onSaved = vi.fn();
    const saver = new DraftSaver({ store: fake.store, onSaved, onError });

    saver.save(FILES, "sketch.js");
    await expect(saver.flush()).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onSaved).not.toHaveBeenCalled();

    saver.save(FILES, "sketch.js");
    await saver.flush();
    expect(fake.calls).toEqual(["put", "put"]);
  });

  it("破棄すると予約中の保存も捨てる", async () => {
    const fake = createFakeStore();
    const saver = new DraftSaver({ store: fake.store });

    saver.save(FILES, "sketch.js");
    await saver.discard(null);
    await vi.advanceTimersByTimeAsync(5000);

    // 消した先から予約が書き戻したら、破棄したことにならない。
    expect(fake.calls).toEqual(["delete"]);
    expect(fake.values.has("new")).toBe(false);
  });

  it("別の作品の下書きを破棄しても、予約中の保存は残る", async () => {
    const fake = createFakeStore();
    const saver = new DraftSaver({ store: fake.store });

    saver.save(FILES, "sketch.js", { sketchId: "AAAAAAAAAAAAAAAA" });
    await saver.discard("BBBBBBBBBBBBBBBB");
    await vi.advanceTimersByTimeAsync(700);

    expect(fake.values.has("sketch:AAAAAAAAAAAAAAAA")).toBe(true);
  });

  it("予約中に作品が変わったら、前の作品の分を先に書く", async () => {
    // まとめると、前の作品の変更が次の作品のキーへ書かれる (あるいは落ちる)。
    const fake = createFakeStore();
    const saver = new DraftSaver({ store: fake.store });

    saver.save({ ...FILES, "sketch.js": "// 新規" }, "sketch.js");
    saver.save({ ...FILES, "sketch.js": "// A" }, "sketch.js", {
      sketchId: "AAAAAAAAAAAAAAAA",
    });
    await vi.advanceTimersByTimeAsync(700);

    expect((fake.values.get("new") as SketchDraft).files["sketch.js"]).toBe(
      "// 新規"
    );
    expect(
      (fake.values.get("sketch:AAAAAAAAAAAAAAAA") as SketchDraft).files[
        "sketch.js"
      ]
    ).toBe("// A");
  });

  it("書き始めたときの版も一緒に書く (#168)", async () => {
    const fake = createFakeStore();
    const saver = new DraftSaver({ store: fake.store });

    saver.save(FILES, "sketch.js", {
      sketchId: "AAAAAAAAAAAAAAAA",
      baseRevision: "rev-1",
    });
    await saver.flush();

    expect(
      (fake.values.get("sketch:AAAAAAAAAAAAAAAA") as SketchDraft).baseRevision
    ).toBe("rev-1");
  });

  it("飛んでいる保存を破棄が追い越さない", async () => {
    const fake = createFakeStore();
    const saver = new DraftSaver({ store: fake.store });

    // 保存が着地する前に破棄が済んでしまうと、消した後から書き戻されて
    // ドラフトが甦る。呼んだ順に着地させる必要がある。
    fake.holdPut();
    saver.save(FILES, "sketch.js");
    const saving = saver.flush();
    const clearing = saver.discard(null);
    fake.release();
    await Promise.all([saving, clearing]);

    expect(fake.calls).toEqual(["put", "delete"]);
    expect(fake.values.has("new")).toBe(false);
  });
});

describe("下書きの掃除 (#168)", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const NOW = 100 * DAY;

  it("30 日より古いものと読めないものを消し、下書き以外のキーには触れない", async () => {
    const fake = createFakeStore();
    fake.values.set("sketch:AAAAAAAAAAAAAAAA", {
      files: FILES,
      sketchId: "AAAAAAAAAAAAAAAA",
      savedAt: NOW - 31 * DAY,
    });
    fake.values.set("sketch:BBBBBBBBBBBBBBBB", {
      files: FILES,
      sketchId: "BBBBBBBBBBBBBBBB",
      savedAt: NOW - 29 * DAY,
    });
    fake.values.set("sketch:CCCCCCCCCCCCCCCC", { files: "壊れている" });
    fake.values.set("unrelated", { savedAt: 0 });

    await cleanupDrafts({ now: NOW, store: fake.store });

    expect([...fake.values.keys()].sort()).toEqual([
      "sketch:BBBBBBBBBBBBBBBB",
      "unrelated",
    ]);
  });

  it("今開いている作品の下書きは古くても消さない", async () => {
    const fake = createFakeStore();
    fake.values.set("sketch:AAAAAAAAAAAAAAAA", {
      files: FILES,
      sketchId: "AAAAAAAAAAAAAAAA",
      savedAt: NOW - 60 * DAY,
    });

    await cleanupDrafts({
      now: NOW,
      keep: "AAAAAAAAAAAAAAAA",
      store: fake.store,
    });

    expect(fake.values.has("sketch:AAAAAAAAAAAAAAAA")).toBe(true);
  });

  it("読めない環境でも投げない", async () => {
    const fake = createFakeStore();
    fake.fail();
    await expect(
      cleanupDrafts({ now: NOW, store: fake.store })
    ).resolves.toBeUndefined();
  });
});
