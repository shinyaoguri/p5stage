/**
 * Gist へ送る形の組み立て (Phase 2-3)。
 *
 * ここを間違えると、静かに困ったことになる — 消したファイルが Gist に残って次に
 * 開くと甦る、空ファイルで保存要求ごと 422 になって他の変更まで落ちる。
 * どちらも「送るものを決める」段階でしか防げない。
 */

import { describe, expect, it } from "vitest";

import { isTitleFileContent } from "@p5stage/shared";

import {
  buildGistFiles,
  buildTitleFiles,
  gistDescription,
  replaceableNames,
  titleFileContent,
  titleFileName,
  unsafeNameChanges,
  unsavableFileNames,
} from "../src/lib/sketches/gist-payload";

const FILES = { "index.html": "<!doctype html>", "sketch.js": "// hi" };
const TITLE = "波紋";
const TITLE_FILE = "!波紋.md";

describe("buildGistFiles", () => {
  it("今あるファイルとタイトルファイルを送る", () => {
    expect(buildGistFiles(FILES, { title: TITLE })).toEqual({
      "index.html": { content: "<!doctype html>" },
      "sketch.js": { content: "// hi" },
      [TITLE_FILE]: { content: titleFileContent(TITLE) },
    });
  });

  it("消えたファイルは null にして削除を伝える", () => {
    // PATCH は送らなかったファイルを残すので、これが無いと Gist に残骸が残る。
    const payload = buildGistFiles(FILES, {
      title: TITLE,
      previousNames: ["index.html", "sketch.js", "style.css"],
    });

    expect(payload["style.css"]).toBeNull();
    expect(payload["sketch.js"]).toEqual({ content: "// hi" });
  });

  it("中身を読めなかったファイルと同じ名前には、タイトルファイルを書かない (#1187)", () => {
    // 目印を確かめられていないので、作者のファイルかもしれない。
    const payload = buildGistFiles(FILES, {
      title: TITLE,
      previousNames: Object.keys(FILES),
      unreadableNames: [TITLE_FILE, "photo.png"],
    });

    expect(Object.keys(payload)).toEqual(Object.keys(FILES));
  });

  it("LICENSE の中身を渡すと LICENSE として書く (#289)", () => {
    const payload = buildGistFiles(FILES, {
      title: TITLE,
      previousNames: ["index.html"],
      license: "SPDX: MIT",
    });

    expect(payload.LICENSE).toEqual({ content: "SPDX: MIT" });
    expect(payload["sketch.js"]).toEqual({ content: "// hi" });
  });

  it("LICENSE が null (未指定) なら書かず、消しもしない", () => {
    // 作者自身の LICENSE (取り込んだ Gist) を、未指定の作品の保存で消さない。
    const payload = buildGistFiles(FILES, {
      title: TITLE,
      previousNames: ["index.html", "sketch.js"],
      license: null,
    });

    expect(payload).not.toHaveProperty("LICENSE");
  });

  it("増えたファイルは削除扱いにしない", () => {
    const payload = buildGistFiles(FILES, {
      title: TITLE,
      previousNames: ["index.html"],
    });

    expect(Object.keys(payload).sort()).toEqual([
      TITLE_FILE,
      "index.html",
      "sketch.js",
    ]);
    expect(payload["sketch.js"]).toEqual({ content: "// hi" });
  });

  describe("タイトルファイル (#303)", () => {
    it("大文字・数字・_ で始まる作者のファイルや LICENSE より前 (ASCII 順) に並ぶ", () => {
      // gist.github.com の見出しは ASCII 順で先頭のファイル名になる。
      const payload = buildGistFiles(
        {
          "01.json": "{}",
          "Ball.js": "// ball",
          "README.md": "# readme",
          "_notes.md": "notes",
          "-a.js": "// a",
          "sketch.js": "// hi",
        },
        { title: TITLE, license: "SPDX: MIT" }
      );

      const sorted = Object.keys(payload).sort();
      expect(sorted[0]).toBe(TITLE_FILE);
      expect(sorted).toContain("LICENSE");
    });

    it("改名すると古いタイトルファイルを null で消す", () => {
      const payload = buildGistFiles(FILES, {
        title: TITLE,
        previousNames: ["index.html", "sketch.js"],
        previousTitleFiles: ["!旧い名前.md"],
      });

      expect(payload["!旧い名前.md"]).toBeNull();
      expect(payload[TITLE_FILE]).toEqual({
        content: titleFileContent(TITLE),
      });
    });

    it("作品名が変わっていなければ消さずに書き直す", () => {
      const payload = buildGistFiles(FILES, {
        title: TITLE,
        previousTitleFiles: [TITLE_FILE],
      });

      expect(payload[TITLE_FILE]).toEqual({
        content: titleFileContent(TITLE),
      });
    });

    it("作者のファイルに同じ名前があれば上書きしない", () => {
      // 取り込んだ Gist に目印の無い `!波紋.md` があったとき。
      const payload = buildGistFiles(
        { ...FILES, [TITLE_FILE]: "作者のメモ" },
        { title: TITLE }
      );

      expect(payload[TITLE_FILE]).toEqual({ content: "作者のメモ" });
    });
  });
});

describe("buildTitleFiles (作品名だけを変えたとき — #303)", () => {
  it("新しい名前のタイトルファイルを書き、古いものを消し、作者のファイルには触れない", () => {
    const payload = buildTitleFiles(
      { files: FILES, truncated: [], titleFiles: ["!旧い名前.md"] },
      TITLE
    );

    expect(payload).toEqual({
      [TITLE_FILE]: { content: titleFileContent(TITLE) },
      "!旧い名前.md": null,
    });
  });

  it("作者のファイル (中身を読めなかったものも) と同じ名前なら書かない", () => {
    expect(
      buildTitleFiles(
        { files: FILES, truncated: [TITLE_FILE], titleFiles: [] },
        TITLE
      )
    ).toEqual({});
  });

  it("今の名前のタイトルファイルは消さずに書き直す", () => {
    expect(
      buildTitleFiles(
        { files: FILES, truncated: [], titleFiles: [TITLE_FILE] },
        TITLE
      )
    ).toEqual({ [TITLE_FILE]: { content: titleFileContent(TITLE) } });
  });
});

describe("titleFileName", () => {
  it("! と .md で作品名を挟む", () => {
    expect(titleFileName("My Sketch")).toBe("!My Sketch.md");
  });

  it("区切り (/ \\) と改行・制御文字は - に置き換える", () => {
    expect(titleFileName("a/b\\c\nd\te")).toBe("!a-b-c-d-e.md");
  });

  it("空・空白だけなら untitled", () => {
    expect(titleFileName("")).toBe("!untitled.md");
    expect(titleFileName("   ")).toBe("!untitled.md");
  });

  it("記号だらけの作品名もファイル名として使える形になる", () => {
    const name = titleFileName("///");
    expect(name).toBe("!---.md");
    expect(titleFileName("!?*<>|:\"'")).toBe("!!?*<>|:\"'.md");
  });
});

describe("titleFileContent", () => {
  it("1 行目に目印を置き、作品名を見出しにする", () => {
    const content = titleFileContent(TITLE);
    expect(isTitleFileContent(content)).toBe(true);
    expect(content).toContain("# 波紋");
  });

  it("作者の Markdown は目印と見なさない", () => {
    expect(isTitleFileContent("# 波紋\n")).toBe(false);
    expect(isTitleFileContent("x\n<!-- p5stage:title -->\n")).toBe(false);
  });
});

describe("replaceableNames", () => {
  it("中身を読めなかったファイルは差分の対象にしない", () => {
    // エディタはその中身を持っていないので、差分を取ると「消えた」ことになり、
    // 次の保存で GitHub 側の大きなファイルを消してしまう。
    const names = replaceableNames({
      files: { "sketch.js": "// hi" },
      truncated: ["big.csv"],
    });

    expect(names).toEqual(["sketch.js"]);
    expect(
      buildGistFiles(
        { "sketch.js": "// hi" },
        { title: TITLE, previousNames: names }
      )
    ).not.toHaveProperty("big.csv");
  });
});

describe("unsafeNameChanges (一覧に載りきらない Gist — #1192)", () => {
  const listed = { "a.js": "a", "b.js": "b" };

  it("足した・消した名前を返し、中身だけの編集は通す", () => {
    const current = { files: listed, fileListIncomplete: true };
    expect(unsafeNameChanges({ ...listed, "a.js": "A" }, current)).toEqual([]);
    expect(unsafeNameChanges({ ...listed, "z.js": "z" }, current)).toEqual([
      "z.js",
    ]);
    // 名前の変更は、足すのと消すのの両方。
    expect(unsafeNameChanges({ "a.js": "a", "c.js": "b" }, current)).toEqual([
      "c.js",
      "b.js",
    ]);
  });

  it("全部載っている Gist では何も断らない", () => {
    expect(
      unsafeNameChanges(
        { "c.js": "c" },
        { files: listed, fileListIncomplete: false }
      )
    ).toEqual([]);
  });
});

describe("unsavableFileNames", () => {
  it("中身が空白だけのファイルを検出する", () => {
    // Gist API は空・空白だけのファイルを 422 で拒む (ADR 0010)。
    expect(
      unsavableFileNames({ "a.js": "", "b.js": " \n\t", "c.js": "x" })
    ).toEqual(["a.js", "b.js"]);
  });

  it("中身があれば何も検出しない", () => {
    expect(unsavableFileNames(FILES)).toEqual([]);
  });
});

describe("gistDescription", () => {
  it("作品名がそのまま読める", () => {
    // 取り込みはここから作品名を戻す (`titleFromDescription`)。
    expect(gistDescription("波紋")).toBe("波紋 — p5stage");
  });
});
