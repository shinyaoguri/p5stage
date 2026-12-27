import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  cleanupDrafts,
  copyDraft,
  DraftSaver,
  findLatestNewDraft,
  loadDraft,
} from "../src/scripts/draft/draft-store";
import type { SketchDraft } from "../src/scripts/draft/draft";
import type { Store } from "../src/scripts/storage/idb-store";

const FILES = { "index.html": "<!doctype html>", "sketch.js": "// hi" };

/** 保存前の新規の置き場 (ADR 0113 決定 1)。 */
const NEW = { newId: "N1" } as const;
const NEW_KEY = "new:N1";
const A = { sketchId: "AAAAAAAAAAAAAAAA" } as const;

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
    // 読むのと消すのを待ちを挟まずに行う (IndexedDB では 1 つのトランザクション)。
    async deleteIf(key, doomed) {
      calls.push("deleteIf");
      if (failing) throw new Error("消せない");
      const value = values.get(key);
      if (value === undefined || !doomed(value)) return false;
      values.delete(key);
      return true;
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
    fake.values.set(NEW_KEY, {
      files: FILES,
      activeFile: "sketch.js",
      savedAt: 5,
      sketchId: null,
      title: "calm-echo-2b9",
    });
    expect(await loadDraft(NEW, fake.store)).toEqual({
      files: FILES,
      activeFile: "sketch.js",
      savedAt: 5,
      sketchId: null,
      title: "calm-echo-2b9",
      baseRevision: null,
      derivedFrom: null,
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

    const a = await loadDraft(A, fake.store);
    const b = await loadDraft({ sketchId: "BBBBBBBBBBBBBBBB" }, fake.store);
    expect(a?.files["sketch.js"]).toBe("// A");
    expect(b?.files["sketch.js"]).toBe("// B");
    // 新規の置き場はまだ無い。
    expect(await loadDraft(NEW, fake.store)).toBeNull();
  });

  it("キーと中身の作品が食い違うものは採らない", async () => {
    // 別の作品の中身として復元すると、そのまま保存したときに上書きしてしまう。
    const fake = createFakeStore();
    fake.values.set("sketch:AAAAAAAAAAAAAAAA", {
      files: FILES,
      sketchId: "BBBBBBBBBBBBBBBB",
    });
    expect(await loadDraft(A, fake.store)).toBeNull();
  });

  it("新規の置き場に保存済みの作品を名乗る中身があれば採らない", async () => {
    const fake = createFakeStore();
    fake.values.set(NEW_KEY, { files: FILES, sketchId: "AAAAAAAAAAAAAAAA" });
    expect(await loadDraft(NEW, fake.store)).toBeNull();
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
    expect(await loadDraft(NEW, fake.store)).toBeNull();
    expect(fake.values.has("current")).toBe(false);
    expect(
      (fake.values.get("sketch:AAAAAAAAAAAAAAAA") as SketchDraft).title
    ).toBe("calm-echo-2b9");
    expect((await loadDraft(A, fake.store))?.files).toEqual(FILES);
  });

  it("移す先に新しい形の下書きがあれば、そちらを残す", async () => {
    const fake = createFakeStore();
    fake.values.set("current", {
      files: FILES,
      sketchId: A.sketchId,
      title: "old",
    });
    fake.values.set("sketch:AAAAAAAAAAAAAAAA", {
      files: FILES,
      sketchId: A.sketchId,
      title: "newer",
    });

    expect((await loadDraft(A, fake.store))?.title).toBe("newer");
    expect(fake.values.has("current")).toBe(false);
  });

  it("読めない古い形は移さずに消す", async () => {
    const fake = createFakeStore();
    fake.values.set("current", { files: "壊れている" });
    fake.values.set("new", { files: "壊れている" });

    expect(await loadDraft(NEW, fake.store)).toBeNull();
    expect([...fake.values.keys()]).toEqual([]);
  });

  it("ADR 0113 より前の新規の 1 枚は、新しい ID の置き場へ移って取り残しとして見つかる", async () => {
    const fake = createFakeStore();
    fake.values.set("new", {
      files: FILES,
      savedAt: 5,
      sketchId: null,
      title: "calm-echo-2b9",
    });

    const found = await findLatestNewDraft(new Set(), fake.store);
    expect(found?.draft.title).toBe("calm-echo-2b9");
    expect(fake.values.has(NEW_KEY)).toBe(false);
    expect(fake.values.has(`new:${found?.newId}`)).toBe(true);
  });

  it("読み込みと取り残しの検索が同時に走っても、古い 1 枚は 1 つの置き場へだけ移る", async () => {
    const fake = createFakeStore();
    fake.values.set("new", { files: FILES, savedAt: 5, sketchId: null });

    await Promise.all([
      loadDraft(NEW, fake.store),
      findLatestNewDraft(new Set(), fake.store),
    ]);

    const moved = [...fake.values.keys()].filter((key) =>
      key.startsWith("new:")
    );
    expect(moved).toHaveLength(1);
  });

  it("読めない環境でも投げずに null を返す", async () => {
    const fake = createFakeStore();
    fake.fail();
    expect(await loadDraft(NEW, fake.store)).toBeNull();
  });
});

describe("取り残された新規の下書き (ADR 0113 決定 5)", () => {
  const draftAt = (savedAt: number, sketchId: string | null = null) => ({
    files: FILES,
    savedAt,
    sketchId,
  });

  it("どのタブにも握られていないもののうち、最新を返す", async () => {
    const fake = createFakeStore();
    fake.values.set("new:old", draftAt(1));
    fake.values.set("new:held", draftAt(9));
    fake.values.set("new:latest", draftAt(5));
    fake.values.set("sketch:AAAAAAAAAAAAAAAA", draftAt(10, A.sketchId));

    const found = await findLatestNewDraft(new Set(["new:held"]), fake.store);
    expect(found?.newId).toBe("latest");
    expect(found?.draft.savedAt).toBe(5);
  });

  it("保存済みの作品を名乗る中身・読めないものは採らない", async () => {
    const fake = createFakeStore();
    fake.values.set("new:claims", draftAt(9, A.sketchId));
    fake.values.set("new:broken", { files: "壊れている" });

    expect(await findLatestNewDraft(new Set(), fake.store)).toBeNull();
  });

  it("教材を書き換えた下書きは、その教材を開いたときにだけ戻す (#1425)", async () => {
    const fake = createFakeStore();
    const ref = (sketchId: string) => ({
      studioId: "StudioLesson0001",
      collectionId: "CollectLesson001",
      sketchId,
    });
    fake.values.set("new:plain", draftAt(1));
    fake.values.set("new:lesson", {
      ...draftAt(5),
      derivedFrom: {
        sketchId: A.sketchId,
        revision: "a".repeat(40),
        sourceVisibility: "public",
        collectionId: "CollectLesson001",
      },
    });

    const latest = async (lesson: ReturnType<typeof ref> | null) =>
      (await findLatestNewDraft(new Set(), fake.store, lesson))?.newId ?? null;
    expect(await latest(null)).toBe("plain");
    expect(await latest(ref(A.sketchId))).toBe("lesson");
    expect(await latest(ref("BBBBBBBBBBBBBBBB"))).toBeNull();
  });

  it("全部握られていれば null", async () => {
    const fake = createFakeStore();
    fake.values.set("new:a", draftAt(1));
    expect(await findLatestNewDraft(new Set(["new:a"]), fake.store)).toBeNull();
  });

  it("読めない環境でも投げずに null を返す", async () => {
    const fake = createFakeStore();
    fake.fail();
    expect(await findLatestNewDraft(new Set(), fake.store)).toBeNull();
  });

  it("写した先の置き場に合わせて中身の作品 ID を揃える", async () => {
    const fake = createFakeStore();
    await copyDraft(
      {
        ...draftAt(3),
        activeFile: "sketch.js",
        title: null,
        baseRevision: null,
        derivedFrom: null,
      },
      { newId: "copy" },
      fake.store
    );
    expect((fake.values.get("new:copy") as SketchDraft).savedAt).toBe(3);
    expect(await loadDraft({ newId: "copy" }, fake.store)).not.toBeNull();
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

    saver.save({ ...FILES, "sketch.js": "1" }, "sketch.js", { slot: NEW });
    await vi.advanceTimersByTimeAsync(300);
    saver.save({ ...FILES, "sketch.js": "12" }, "sketch.js", { slot: NEW });
    await vi.advanceTimersByTimeAsync(600);
    expect(fake.calls).toEqual([]);

    await vi.advanceTimersByTimeAsync(100);
    expect(fake.calls).toEqual(["put"]);
    expect((fake.values.get(NEW_KEY) as SketchDraft).files["sketch.js"]).toBe(
      "12"
    );
  });

  it("作品 ID と名前も一緒に書く", async () => {
    const fake = createFakeStore();
    const saver = new DraftSaver({ store: fake.store });

    // 保存前の作品の名前はここにしか置き場が無い (#41 の 3)。落とすと、リロードの
    // たびに別の名前が振られて別の作品に見える。
    saver.save(FILES, "sketch.js", { slot: A, title: "misty-dune-4kz" });
    await vi.advanceTimersByTimeAsync(700);

    // 置き場のキーも作品で分ける (#168)。
    const written = fake.values.get("sketch:AAAAAAAAAAAAAAAA") as SketchDraft;
    expect(written.sketchId).toBe("AAAAAAAAAAAAAAAA");
    expect(written.title).toBe("misty-dune-4kz");
  });

  it("新規の置き場には作品 ID を null で書き、付随情報を渡さなければ null で書く", async () => {
    const fake = createFakeStore();
    const saver = new DraftSaver({ store: fake.store });

    saver.save(FILES, "sketch.js", { slot: NEW });
    await vi.advanceTimersByTimeAsync(700);

    const written = fake.values.get(NEW_KEY) as SketchDraft;
    expect(written.sketchId).toBeNull();
    expect(written.title).toBeNull();
  });

  it("打鍵が続いていても最長の待ち時間で一度書く", async () => {
    const fake = createFakeStore();
    const saver = new DraftSaver({ store: fake.store });

    // 間引きの期限だけだと、書き続けている人ほど保存されないことになる。
    for (let i = 0; i < 20; i += 1) {
      saver.save({ ...FILES, "sketch.js": `${i}` }, "sketch.js", { slot: NEW });
      await vi.advanceTimersByTimeAsync(200);
    }

    expect(fake.calls).toEqual(["put"]);
    const saved = fake.values.get(NEW_KEY) as SketchDraft;
    // 3000ms 時点までに届いていた内容が書かれている (途中の姿でよい)。
    expect(saved.files["sketch.js"]).toBe("14");
  });

  it("最長の待ち時間は書くたびに引き直す", async () => {
    const fake = createFakeStore();
    const saver = new DraftSaver({ store: fake.store });

    saver.save(FILES, "sketch.js", { slot: NEW });
    await vi.advanceTimersByTimeAsync(700);
    expect(fake.calls).toEqual(["put"]);

    saver.save({ ...FILES, "sketch.js": "next" }, "sketch.js", { slot: NEW });
    await vi.advanceTimersByTimeAsync(700);
    expect(fake.calls).toEqual(["put", "put"]);
  });

  it("flush は予約を待たずに書き、予約が無ければ何もしない", async () => {
    const fake = createFakeStore();
    const saver = new DraftSaver({ store: fake.store });

    saver.save(FILES, "index.html", { slot: NEW });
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

    saver.save(FILES, "sketch.js", { slot: NEW });
    await expect(saver.flush()).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onSaved).not.toHaveBeenCalled();

    saver.save(FILES, "sketch.js", { slot: NEW });
    await saver.flush();
    expect(fake.calls).toEqual(["put", "put"]);
  });

  it("破棄すると予約中の保存も捨てる", async () => {
    const fake = createFakeStore();
    const saver = new DraftSaver({ store: fake.store });

    saver.save(FILES, "sketch.js", { slot: NEW });
    await saver.discard(NEW);
    await vi.advanceTimersByTimeAsync(5000);

    // 消した先から予約が書き戻したら、破棄したことにならない。
    expect(fake.calls).toEqual(["delete"]);
    expect(fake.values.has(NEW_KEY)).toBe(false);
  });

  it("別の作品の下書きを破棄しても、予約中の保存は残る", async () => {
    const fake = createFakeStore();
    const saver = new DraftSaver({ store: fake.store });

    saver.save(FILES, "sketch.js", { slot: A });
    await saver.discard({ sketchId: "BBBBBBBBBBBBBBBB" });
    await vi.advanceTimersByTimeAsync(700);

    expect(fake.values.has("sketch:AAAAAAAAAAAAAAAA")).toBe(true);
  });

  it("予約中に置き場が変わったら、前の置き場の分を先に書く", async () => {
    // まとめると、前の作品の変更が次の作品のキーへ書かれる (あるいは落ちる)。
    const fake = createFakeStore();
    const saver = new DraftSaver({ store: fake.store });

    saver.save({ ...FILES, "sketch.js": "// 新規" }, "sketch.js", {
      slot: NEW,
    });
    saver.save({ ...FILES, "sketch.js": "// A" }, "sketch.js", { slot: A });
    await vi.advanceTimersByTimeAsync(700);

    expect((fake.values.get(NEW_KEY) as SketchDraft).files["sketch.js"]).toBe(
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

    saver.save(FILES, "sketch.js", { slot: A, baseRevision: "rev-1" });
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
    saver.save(FILES, "sketch.js", { slot: NEW });
    const saving = saver.flush();
    const clearing = saver.discard(NEW);
    fake.release();
    await Promise.all([saving, clearing]);

    expect(fake.calls).toEqual(["put", "delete"]);
    expect(fake.values.has(NEW_KEY)).toBe(false);
  });
});

/**
 * 保存が通った後の破棄 (#947)。保存済みの作品の置き場はタブの間で共有している
 * (ADR 0113)。タブは DraftSaver を 1 つずつ持つので、同じ保存先を 2 つの DraftSaver で
 * 書いて 2 つのタブを再現する。
 */
describe("保存が通った後の下書きの破棄 (#947)", () => {
  const A_KEY = "sketch:AAAAAAAAAAAAAAAA";
  const SENT = { ...FILES, "sketch.js": "// このタブで保存した" };
  const UNSENT = { ...FILES, "sketch.js": "// 別のタブでまだ保存していない" };

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const storedFiles = (fake: ReturnType<typeof createFakeStore>) =>
    (fake.values.get(A_KEY) as SketchDraft | undefined)?.files;

  it("別のタブが後から書いた下書きは、このタブの保存が通っても消さない", async () => {
    const fake = createFakeStore();
    const mine = new DraftSaver({ store: fake.store });
    const other = new DraftSaver({ store: fake.store });

    mine.save(SENT, "sketch.js", { slot: A });
    await mine.flush();
    other.save(UNSENT, "sketch.js", { slot: A });
    await other.flush();

    // 消すと、別のタブの書きかけはそのタブのメモリにしか無くなる。
    await mine.discardSaved(A, SENT);
    expect(storedFiles(fake)).toEqual(UNSENT);
  });

  it("このタブが書いた下書きは、保存が通れば消す。後から打った予約中の分も捨てる", async () => {
    const fake = createFakeStore();
    const mine = new DraftSaver({ store: fake.store });

    mine.save({ ...FILES, "sketch.js": "// 途中" }, "sketch.js", { slot: A });
    await mine.flush();
    // 置き場には途中の姿があり、保存できたのはその後の予約中の中身。
    mine.save(SENT, "sketch.js", { slot: A });
    await mine.discardSaved(A, SENT);
    await vi.advanceTimersByTimeAsync(5000);

    expect(fake.values.has(A_KEY)).toBe(false);
  });

  it("保存できた中身と同じ下書きは、どのタブが書いたものでも消す", async () => {
    const fake = createFakeStore();
    const mine = new DraftSaver({ store: fake.store });
    const other = new DraftSaver({ store: fake.store });

    other.save(SENT, "sketch.js", { slot: A });
    await other.flush();
    await mine.discardSaved(A, SENT);

    expect(fake.values.has(A_KEY)).toBe(false);
  });

  it("開いたときに戻した下書きは、このタブの分として消す", async () => {
    const fake = createFakeStore();
    // 閉じたタブ (前に開いていたページ) が書いた下書き。
    fake.values.set(A_KEY, {
      files: UNSENT,
      activeFile: "sketch.js",
      savedAt: 5,
      sketchId: A.sketchId,
    });
    const restored = await loadDraft(A, fake.store);
    if (restored === null) throw new Error("下書きを読めない");

    const mine = new DraftSaver({ store: fake.store });
    mine.adopt(A, restored);
    // 戻した中身を書き換えて保存した。置き場の下書きは保存した中身の手前の姿。
    await mine.discardSaved(A, SENT);

    expect(fake.values.has(A_KEY)).toBe(false);
  });

  it("戻していない下書き (古い版の下書きなど) は、保存した中身と違えば残す", async () => {
    const fake = createFakeStore();
    fake.values.set(A_KEY, {
      files: UNSENT,
      activeFile: "sketch.js",
      savedAt: 5,
      sketchId: A.sketchId,
    });

    const mine = new DraftSaver({ store: fake.store });
    await mine.discardSaved(A, SENT);

    expect(storedFiles(fake)).toEqual(UNSENT);
  });

  it("読めない下書きは消す", async () => {
    const fake = createFakeStore();
    fake.values.set(A_KEY, { files: "壊れている" });

    const mine = new DraftSaver({ store: fake.store });
    await mine.discardSaved(A, SENT);

    expect(fake.values.has(A_KEY)).toBe(false);
  });

  it("消せなくても投げずに伝える", async () => {
    const fake = createFakeStore();
    const onError = vi.fn();
    const mine = new DraftSaver({ store: fake.store, onError });

    fake.fail();
    await expect(mine.discardSaved(A, SENT)).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledTimes(1);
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

  it("どこかのタブが開いている置き場は古くても消さない (ADR 0113 決定 2)", async () => {
    const fake = createFakeStore();
    fake.values.set("sketch:AAAAAAAAAAAAAAAA", {
      files: FILES,
      sketchId: "AAAAAAAAAAAAAAAA",
      savedAt: NOW - 60 * DAY,
    });
    fake.values.set("new:other-tab", {
      files: FILES,
      sketchId: null,
      savedAt: NOW - 60 * DAY,
    });
    fake.values.set("new:closed-tab", {
      files: FILES,
      sketchId: null,
      savedAt: NOW - 60 * DAY,
    });

    await cleanupDrafts({
      now: NOW,
      keep: new Set(["sketch:AAAAAAAAAAAAAAAA", "new:other-tab"]),
      store: fake.store,
    });

    expect([...fake.values.keys()].sort()).toEqual([
      "new:other-tab",
      "sketch:AAAAAAAAAAAAAAAA",
    ]);
  });

  it("読めない環境でも投げない", async () => {
    const fake = createFakeStore();
    fake.fail();
    await expect(
      cleanupDrafts({ now: NOW, store: fake.store })
    ).resolves.toBeUndefined();
  });
});
