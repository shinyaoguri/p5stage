import { describe, expect, it } from "vitest";

import {
  draftKey,
  isDraftKey,
  newDraftIdFromKey,
  parseDraft,
  planDraftCleanup,
} from "../src/scripts/draft/draft";

const FILES = { "index.html": "<!doctype html>", "sketch.js": "// hi" };

describe("ドラフトの読み取り", () => {
  it("書いたとおりに読み戻せる", () => {
    expect(
      parseDraft({
        files: FILES,
        activeFile: "sketch.js",
        savedAt: 1234,
        sketchId: "AAAAAAAAAAAAAAAA",
        title: "neon-wave-7fq",
      })
    ).toEqual({
      files: FILES,
      activeFile: "sketch.js",
      savedAt: 1234,
      sketchId: "AAAAAAAAAAAAAAAA",
      title: "neon-wave-7fq",
      baseRevision: null,
      derivedFrom: null,
    });
  });

  it("書き始めたときの版を読む。無い・形が違えば null (#168)", () => {
    expect(
      parseDraft({ files: FILES, baseRevision: "rev-1" })?.baseRevision
    ).toBe("rev-1");
    expect(parseDraft({ files: FILES })?.baseRevision).toBeNull();
    expect(
      parseDraft({ files: FILES, baseRevision: 3 })?.baseRevision
    ).toBeNull();
    expect(
      parseDraft({ files: FILES, baseRevision: "" })?.baseRevision
    ).toBeNull();
  });

  it("名前が読めなければ「まだ付いていない」として読む", () => {
    // 呼び出し側が自動生成で埋める (#41 の 3)。下書き全体を捨てる理由にはならない。
    expect(parseDraft({ files: FILES })?.title).toBeNull();
    expect(parseDraft({ files: FILES, title: 42 })?.title).toBeNull();
    expect(parseDraft({ files: FILES, title: "   " })?.title).toBeNull();
  });

  it("作品 ID が無ければ「まだ保存していない下書き」として読む", () => {
    // 保存済みの作品の中身として復元されると、開いた作品を別物で上書きしうる。
    expect(parseDraft({ files: FILES, savedAt: 1 })?.sketchId).toBeNull();
    expect(parseDraft({ files: FILES, sketchId: 42 })?.sketchId).toBeNull();
    expect(parseDraft({ files: FILES, sketchId: "" })?.sketchId).toBeNull();
  });

  it("ファイル構成が読めないものは捨てる", () => {
    // 中身は倒しようがないので、ここだけは全体を捨てて既定で始める。
    expect(parseDraft(undefined)).toBeNull();
    expect(parseDraft(null)).toBeNull();
    expect(parseDraft("draft")).toBeNull();
    expect(parseDraft([FILES])).toBeNull();
    expect(parseDraft({})).toBeNull();
    expect(parseDraft({ files: {} })).toBeNull();
    expect(parseDraft({ files: { "sketch.js": 1 } })).toBeNull();
    expect(parseDraft({ files: { "dir/sketch.js": "" } })).toBeNull();
  });

  it("開いていたファイルが消えていたら先頭のファイルへ倒す", () => {
    // 別タブで消した・手で書き換えた場合。下書き全体を捨てる理由にはならない。
    const draft = parseDraft({ files: FILES, activeFile: "gone.js" });
    expect(draft?.activeFile).toBe("index.html");
    expect(draft?.files).toEqual(FILES);
  });

  it("時刻が読めなければ 0 として扱う", () => {
    expect(parseDraft({ files: FILES, savedAt: "きのう" })?.savedAt).toBe(0);
    expect(parseDraft({ files: FILES, savedAt: NaN })?.savedAt).toBe(0);
  });

  it("上限を超える大きさでも捨てない", () => {
    // 1MB は Gist の制約 (Phase 2)。手元の下書きを消す理由にはならない。
    const huge = { "index.html": "a".repeat(1_000_001) };
    expect(
      parseDraft({ files: huge, activeFile: "index.html" })
    ).not.toBeNull();
  });
});

describe("下書きのキー (#168 / ADR 0113 決定 1)", () => {
  it("作品ごとに 1 つ、保存前の新規も新規ごとに 1 つ", () => {
    expect(draftKey({ sketchId: "AAAAAAAAAAAAAAAA" })).toBe(
      "sketch:AAAAAAAAAAAAAAAA"
    );
    expect(draftKey({ newId: "N1" })).toBe("new:N1");
    expect(newDraftIdFromKey("new:N1")).toBe("N1");
  });

  it("古い形 (`new` の 1 枚・`current`) と空の ID は今の形のキーに数えない", () => {
    expect(isDraftKey("new")).toBe(false);
    expect(isDraftKey("current")).toBe(false);
    expect(isDraftKey("new:")).toBe(false);
    expect(newDraftIdFromKey("new:")).toBeNull();
    expect(newDraftIdFromKey("sketch:AAAAAAAAAAAAAAAA")).toBeNull();
    expect(isDraftKey("new:N1")).toBe(true);
    expect(isDraftKey("sketch:AAAAAAAAAAAAAAAA")).toBe(true);
  });
});

describe("下書きの掃除の計画 (#168)", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const NOW = 100 * DAY;
  const entry = (key: string, ageDays: number | null) => ({
    key,
    savedAt: ageDays === null ? null : NOW - ageDays * DAY,
  });

  it("30 日を超えたもの・読めないものを消す", () => {
    expect(
      planDraftCleanup(
        [entry("a", 31), entry("b", 30), entry("c", null), entry("d", 1)],
        NOW
      ).sort()
    ).toEqual(["a", "c"]);
  });

  it("20 件を超えたら古いものから消す", () => {
    const entries = Array.from({ length: 22 }, (_, i) => entry(`k${i}`, i));
    expect(planDraftCleanup(entries, NOW).sort()).toEqual(["k20", "k21"]);
  });

  it("今開いている作品の下書きは、古くても数が溢れても消さない", () => {
    const entries = [
      ...Array.from({ length: 20 }, (_, i) => entry(`k${i}`, i)),
      entry("open", 40),
    ];
    expect(planDraftCleanup(entries, NOW, { keep: new Set(["open"]) })).toEqual(
      []
    );
  });

  it("同じ時刻ならキーで決まる (毎回同じものを残す)", () => {
    const entries = [entry("b", 1), entry("a", 1), entry("c", 1)];
    expect(planDraftCleanup(entries, NOW, { maxCount: 2 })).toEqual(["c"]);
  });
});
