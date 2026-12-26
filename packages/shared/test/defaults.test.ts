import { describe, expect, it } from "vitest";

import {
  DEFAULT_SKETCH_FILES,
  P5_CDN_URL,
  P5_VERSION,
  PAST_DEFAULT_SKETCH_FILES,
} from "../src/defaults";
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

describe("既定テンプレートの配置", () => {
  const css = DEFAULT_SKETCH_FILES["style.css"] ?? "";

  it("style.css がキャンバスを面の中央に置く (#642)", () => {
    expect(css).toMatch(
      /body\s*\{[^}]*display:\s*grid;[^}]*place-items:\s*center;/
    );
    expect(css).toMatch(/body\s*\{[^}]*height:\s*100vh;/);
  });

  it("canvas を block にして、面いっぱいのキャンバスの下に隙間を作らない", () => {
    expect(css).toMatch(/canvas\s*\{[^}]*display:\s*block;/);
  });

  it("過去のテンプレートは、ファイルの構成が今と同じで中身が違う", () => {
    for (const past of PAST_DEFAULT_SKETCH_FILES) {
      expect(Object.keys(past).sort()).toEqual(
        Object.keys(DEFAULT_SKETCH_FILES).sort()
      );
      expect(past).not.toEqual(DEFAULT_SKETCH_FILES);
    }
  });
});
