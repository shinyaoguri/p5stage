/**
 * 作品の中身の指紋 (`lib/sketches/fingerprint.ts` — #450 / ADR 0084)。
 *
 * 約束は 2 つ。
 *
 * - **空白・コメント・p5.js の版の違いだけなら、同じ中身と数える。** 雛形の字下げを整えた
 *   だけ・古い版のテンプレートで作っただけの作品を、雛形と見分けられる
 * - **1 トークンでも書けば、違う中身と数える。** ファイルを足す・消す・改名するのも変更
 */

import {
  DEFAULT_SKETCH_FILES,
  ENTRY_FILE,
  P5_VERSION,
  PAST_DEFAULT_SKETCH_FILES,
} from "@p5stage/shared";
import { describe, expect, it } from "vitest";

import {
  contentFingerprint,
  contentVerdict,
  normalizeFile,
} from "../src/lib/sketches/fingerprint";

const DEFAULT_JS = DEFAULT_SKETCH_FILES["sketch.js"] ?? "";
const DEFAULT_HTML = DEFAULT_SKETCH_FILES[ENTRY_FILE] ?? "";

function withFile(name: string, content: string) {
  return { ...DEFAULT_SKETCH_FILES, [name]: content };
}

describe("雛形のまま", () => {
  it("既定のテンプレートそのものは雛形", async () => {
    expect((await contentVerdict(DEFAULT_SKETCH_FILES)).template).toBe(true);
  });

  it.each([
    [
      "字下げと改行を変えた",
      DEFAULT_JS.replaceAll("  ", "\t").replaceAll("\n", "\n\n"),
    ],
    ["行コメントを足した", `// はじめての作品\n${DEFAULT_JS}`],
    ["ブロックコメントを足した", `/* メモ\n   あとで直す */\n${DEFAULT_JS}`],
  ])("%s sketch.js も雛形", async (_, js) => {
    expect((await contentVerdict(withFile("sketch.js", js))).template).toBe(
      true
    );
  });

  it("p5.js の版だけ違う index.html も雛形 (Dependabot で上がる前の雛形)", async () => {
    const older = DEFAULT_HTML.replace(`p5@${P5_VERSION}`, "p5@1.9.0");
    expect(older).not.toBe(DEFAULT_HTML);
    expect((await contentVerdict(withFile(ENTRY_FILE, older))).template).toBe(
      true
    );
  });

  it("HTML のコメントと CSS のコメントも数えない", async () => {
    const html = DEFAULT_HTML.replace("<body>", "<body>\n<!-- ここに書く -->");
    const css = `/* 余白を消す */\n${DEFAULT_SKETCH_FILES["style.css"] ?? ""}`;
    const verdict = await contentVerdict({
      ...DEFAULT_SKETCH_FILES,
      [ENTRY_FILE]: html,
      "style.css": css,
    });
    expect(verdict.template).toBe(true);
  });

  it.each([
    ["数を 1 つ変えた", DEFAULT_JS.replace("background(20)", "background(21)")],
    ["行を足した", `${DEFAULT_JS}\nfunction mousePressed() {}\n`],
    ["空にした", ""],
  ])("%s sketch.js は雛形ではない", async (_, js) => {
    expect((await contentVerdict(withFile("sketch.js", js))).template).toBe(
      false
    );
  });

  it.each(PAST_DEFAULT_SKETCH_FILES.map((files, i) => [i, files] as const))(
    "過去の既定テンプレート (%i) のままの作品も雛形",
    async (_, files) => {
      expect(await contentFingerprint(files)).not.toBe(
        await contentFingerprint(DEFAULT_SKETCH_FILES)
      );
      expect((await contentVerdict(files)).template).toBe(true);
    }
  );

  it("今と過去のテンプレートを混ぜた作品は雛形ではない", async () => {
    const past = PAST_DEFAULT_SKETCH_FILES[0];
    expect(past).toBeDefined();
    const mixed = {
      ...past,
      "sketch.js": DEFAULT_JS.replace("background(20)", "background(21)"),
    };
    expect((await contentVerdict(mixed)).template).toBe(false);
  });

  it("ファイルを足した作品は雛形ではない", async () => {
    expect((await contentVerdict(withFile("data.json", "{}"))).template).toBe(
      false
    );
  });

  it("ファイルを消した・改名した作品は雛形ではない", async () => {
    const { "style.css": css = "", ...rest } = DEFAULT_SKETCH_FILES;
    expect((await contentVerdict(rest)).template).toBe(false);
    expect((await contentVerdict({ ...rest, "main.css": css })).template).toBe(
      false
    );
  });
});

describe("中身の指紋", () => {
  it("ファイルの並び順に左右されない", async () => {
    const reversed = Object.fromEntries(
      Object.entries(DEFAULT_SKETCH_FILES).reverse()
    );
    expect(await contentFingerprint(reversed)).toBe(
      await contentFingerprint(DEFAULT_SKETCH_FILES)
    );
  });

  it("中身をファイルの間で動かしたら違う指紋になる (ファイル名と組で取る)", async () => {
    const a = await contentFingerprint({ "a.js": "x()", "b.js": "" });
    const b = await contentFingerprint({ "a.js": "", "b.js": "x()" });
    expect(a).not.toBe(b);
  });

  it("文字列の中身の変更は違う指紋になる", async () => {
    const a = await contentFingerprint({ "sketch.js": 'text("hello", 0, 0)' });
    const b = await contentFingerprint({ "sketch.js": 'text("world", 0, 0)' });
    expect(a).not.toBe(b);
  });
});

describe("正規化", () => {
  it("JS は行コメント・ブロックコメント・空白を落とす", () => {
    expect(normalizeFile("sketch.js", "a(1); // x\n/* y */ b( 2 );")).toBe(
      "a(1);b(2);"
    );
  });

  it("JS 以外のファイルでは // を落とさない (CSS の URL など)", () => {
    expect(
      normalizeFile("style.css", "a { background: url(https://x/y.png); }")
    ).toBe("a{background:url(https://x/y.png);}");
  });

  it("p5.js の版を畳む", () => {
    expect(
      normalizeFile(
        "index.html",
        '<script src="https://cdn.jsdelivr.net/npm/p5@2.0.3/lib/p5.min.js"></script>'
      )
    ).toBe(
      '<scriptsrc="https://cdn.jsdelivr.net/npm/p5@/lib/p5.min.js"></script>'
    );
  });
});
