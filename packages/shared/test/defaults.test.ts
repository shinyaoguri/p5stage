import { describe, expect, it } from "vitest";

import { DEFAULT_SKETCH_FILES, P5_CDN_URL, P5_VERSION } from "../src/defaults";
import { ENTRY_FILE } from "../src/files";

describe("既定テンプレートの p5.js", () => {
  it("完全なバージョン (major.minor.patch) で指す", () => {
    // `p5@1` / `p5@1.11` / `p5@latest` のような浮いた指定に戻すと、保存した作品が
    // 書いたときと違う版で動く (ADR 0029)。
    expect(P5_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(P5_CDN_URL).toBe(
      `https://cdn.jsdelivr.net/npm/p5@${P5_VERSION}/lib/p5.min.js`
    );
  });

  it("index.html がその URL を読み込む", () => {
    expect(DEFAULT_SKETCH_FILES[ENTRY_FILE]).toContain(
      `<script src="${P5_CDN_URL}"></script>`
    );
  });

  it("補完の型定義 (@types/p5 の 1.x — ADR 0021) とメジャーが揃っている", () => {
    // 2 系へ動かすときは、型定義の選び直しも同じ変更で行う。
    expect(P5_VERSION.split(".")[0]).toBe("1");
  });
});
