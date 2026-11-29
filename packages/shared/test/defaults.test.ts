import { describe, expect, it } from "vitest";

import { DEFAULT_SKETCH_FILES, P5_CDN_URL, P5_VERSION } from "../src/defaults";
import { ENTRY_FILE } from "../src/files";

describe("既定テンプレートの p5.js", () => {
  it("完全なバージョン (major.minor.patch) で指す", () => {
    // `p5@2` / `p5@2.4` / `^2.4.0` のような浮いた指定に戻すと、保存した作品が
    // 書いたときと違う版で動く (ADR 0029)。package.json の固定が外れたときもここで落ちる。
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
});
