/**
 * 本体のページの CSP (ADR 0075)。
 *
 * - `finalizeCsp`: Astro が出したヘッダーに、実行時にしか決まらない部分
 *   (実行 iframe のオリジン・動画の埋め込み・frame-ancestors・nonce) を足す
 * - 先読みのスクリプト: 本文と CSP のハッシュが同じ定数から出ていること
 */

import { describe, expect, it } from "vitest";

import {
  EMBED_FRAME_SOURCES,
  createCspNonce,
  finalizeCsp,
} from "../src/lib/csp/policy";
import {
  PRE_PAINT_SCRIPTS,
  SKETCH_GRID_SIZE_PRE_PAINT_SCRIPT,
  THEME_PRE_PAINT_SCRIPT,
  cspScriptHash,
} from "../src/lib/csp/pre-paint";
import { SKETCH_GRID_SIZE_STORAGE_KEY } from "../src/lib/sketches/grid-size";
import {
  DEFAULT_THEME,
  LEGACY_SCHEME_STORAGE_KEY,
  THEME_STORAGE_KEY,
  serializeTheme,
  themePaint,
} from "../src/lib/theme";

const PREVIEW_ORIGIN = "https://preview.p5stage.org";
const ASSETS_ORIGIN = "https://assets.p5stage.org";
const NONCE = "bm9uY2Utbm9uY2Utbm9uY2U=";

/** Astro 7 がオンデマンドのページに付ける形に似せた土台。 */
const ASTRO_HEADER =
  "default-src 'self'; img-src 'self' data: blob: https:; object-src 'none'; " +
  "frame-ancestors https://evil.example; " +
  "script-src 'self' 'sha256-AAAA'; style-src 'self' 'unsafe-inline'";

function directives(header: string): Map<string, string[]> {
  return new Map(
    header.split(";").map((part) => {
      const [name = "", ...values] = part.trim().split(/\s+/);
      return [name, values];
    })
  );
}

describe("finalizeCsp", () => {
  const finalized = directives(
    finalizeCsp(ASTRO_HEADER, {
      previewOrigin: PREVIEW_ORIGIN,
      assetsOrigin: ASSETS_ORIGIN,
      nonce: NONCE,
    })
  );

  it("作品ごとの実行オリジン (#628) があれば、共有の実行オリジンの次に足す", () => {
    const withSketches = directives(
      finalizeCsp(ASTRO_HEADER, {
        previewOrigin: PREVIEW_ORIGIN,
        sketchOriginSource: "https://*.p5stage.org",
        assetsOrigin: ASSETS_ORIGIN,
        nonce: NONCE,
      })
    );
    expect(withSketches.get("frame-src")).toEqual([
      "'self'",
      PREVIEW_ORIGIN,
      "https://*.p5stage.org",
      ...EMBED_FRAME_SOURCES,
    ]);
  });

  it("frame-src に実行 iframe のオリジンと動画の埋め込みを許す", () => {
    // 土台に frame-src が無いので、default-src ('self') を継いだ上に足す。
    expect(finalized.get("frame-src")).toEqual([
      "'self'",
      PREVIEW_ORIGIN,
      ...EMBED_FRAME_SOURCES,
    ]);
  });

  it("本体を他所に埋め込ませない (土台の値を上書きする)", () => {
    expect(finalized.get("frame-ancestors")).toEqual(["'none'"]);
  });

  it("script-src に nonce を足し、Astro のハッシュと 'self' は残す", () => {
    expect(finalized.get("script-src")).toEqual([
      "'self'",
      "'sha256-AAAA'",
      `'nonce-${NONCE}'`,
    ]);
  });

  it("img-src と media-src にアセット配信のオリジンを名指しで足す (http の環境では https: に含まれない)", () => {
    expect(finalized.get("img-src")).toEqual([
      "'self'",
      "data:",
      "blob:",
      "https:",
      ASSETS_ORIGIN,
    ]);
    expect(finalized.get("media-src")).toEqual(["'self'", ASSETS_ORIGIN]);
  });

  it("それ以外の directive は変えない", () => {
    expect(finalized.get("default-src")).toEqual(["'self'"]);
    expect(finalized.get("object-src")).toEqual(["'none'"]);
    expect(finalized.get("style-src")).toEqual(["'self'", "'unsafe-inline'"]);
  });

  it("script-src-elem があればそちらにも nonce を足す (ブラウザは script-src へ戻らない)", () => {
    const withElem = directives(
      finalizeCsp(`${ASTRO_HEADER}; script-src-elem 'self' 'sha256-BBBB'`, {
        previewOrigin: PREVIEW_ORIGIN,
        assetsOrigin: ASSETS_ORIGIN,
        nonce: NONCE,
      })
    );
    expect(withElem.get("script-src-elem")).toContain(`'nonce-${NONCE}'`);
  });

  it("実行 iframe の設定が壊れていれば、動画の埋め込みだけを許す", () => {
    const broken = directives(
      finalizeCsp(ASTRO_HEADER, {
        previewOrigin: null,
        assetsOrigin: null,
        nonce: NONCE,
      })
    );
    expect(broken.get("frame-src")).toEqual(["'self'", ...EMBED_FRAME_SOURCES]);
  });

  it("土台の frame-src 'none' は、足すときに外す ('none' は他の値と並べると無視される)", () => {
    const none = directives(
      finalizeCsp(`${ASTRO_HEADER}; frame-src 'none'`, {
        previewOrigin: PREVIEW_ORIGIN,
        assetsOrigin: ASSETS_ORIGIN,
        nonce: NONCE,
      })
    );
    expect(none.get("frame-src")).not.toContain("'none'");
    expect(none.get("frame-src")).toContain(PREVIEW_ORIGIN);
  });
});

describe("finalizeCsp の connect-src (cast の顔 — #673)", () => {
  it("足すオリジンがあれば connect-src に名指しで足す", () => {
    const finalized = directives(
      finalizeCsp(`${ASTRO_HEADER}; connect-src 'self'`, {
        previewOrigin: null,
        sketchOriginSource: "https://*.p5stage.org",
        assetsOrigin: null,
        connectSources: ["https://p5stage.org"],
        nonce: NONCE,
      })
    );
    expect(finalized.get("connect-src")).toEqual([
      "'self'",
      "https://p5stage.org",
    ]);
    expect(finalized.get("frame-src")).toContain("https://*.p5stage.org");
  });

  it("無ければ connect-src を変えない (本体のページ)", () => {
    const finalized = directives(
      finalizeCsp(`${ASTRO_HEADER}; connect-src 'self'`, {
        previewOrigin: PREVIEW_ORIGIN,
        assetsOrigin: null,
        nonce: NONCE,
      })
    );
    expect(finalized.get("connect-src")).toEqual(["'self'"]);
  });
});

describe("finalizeCsp の script-src のオリジン (Web Analytics — #828)", () => {
  it("足すオリジンを script-src と script-src-elem に nonce と並べて足す", () => {
    const finalized = directives(
      finalizeCsp(`${ASTRO_HEADER}; script-src-elem 'self' 'sha256-abc='`, {
        previewOrigin: null,
        assetsOrigin: null,
        scriptSources: ["https://static.cloudflareinsights.com"],
        nonce: NONCE,
      })
    );
    for (const name of ["script-src", "script-src-elem"]) {
      expect(finalized.get(name)).toContain(
        "https://static.cloudflareinsights.com"
      );
      expect(finalized.get(name)).toContain(`'nonce-${NONCE}'`);
    }
  });

  it("無ければ script-src にオリジンを足さない (ほかのページ)", () => {
    const finalized = directives(
      finalizeCsp(ASTRO_HEADER, {
        previewOrigin: null,
        assetsOrigin: null,
        nonce: NONCE,
      })
    );
    expect(
      finalized.get("script-src")?.filter((value) => value.startsWith("https:"))
    ).toEqual([]);
  });
});

describe("createCspNonce", () => {
  it("応答ごとに違う 128 bit の値を base64 で返す", () => {
    const a = createCspNonce();
    const b = createCspNonce();
    expect(a).not.toBe(b);
    expect(atob(a)).toHaveLength(16);
  });
});

describe("先読みのスクリプト", () => {
  it("CSP が許すのは両方の本文のハッシュ", () => {
    expect(PRE_PAINT_SCRIPTS).toEqual([
      THEME_PRE_PAINT_SCRIPT,
      SKETCH_GRID_SIZE_PRE_PAINT_SCRIPT,
    ]);
  });

  it("ハッシュは CSP の sha256 の形 (ブラウザが本文から数える値と同じ)", async () => {
    // `echo -n 'alert(1)' | openssl dgst -sha256 -binary | base64`
    expect(await cspScriptHash("alert(1)")).toBe(
      "sha256-bhHHL3z2vDgxUt0W3dWQOrprscmda2Y5pLsLg4GF+pI="
    );
  });

  /**
   * 先読みを、覚えた値 `stored` の端末で走らせ、`<html>` に当てたものを返す。
   * 単体テストは DOM を持たないので、本文が触るものだけを差し替える。
   */
  function runPrePaint(source: string, stored: Record<string, string>) {
    const dataset: Record<string, string> = {};
    const style: Record<string, string> = {};
    const localStorage = { getItem: (key: string) => stored[key] ?? null };
    const documentElement = {
      dataset,
      style: {
        setProperty: (name: string, value: string) => {
          style[name] = value;
        },
      },
    };
    new Function("localStorage", "document", source)(localStorage, {
      documentElement,
    });
    return { dataset, style };
  }
  const nothing = { dataset: {}, style: {} };
  const paintTheme = (stored: string) =>
    runPrePaint(THEME_PRE_PAINT_SCRIPT, { [THEME_STORAGE_KEY]: stored });

  it("テーマの先読みは、覚えた明暗と色を当てる", () => {
    const choice = { id: "rose", custom: null } as const;
    const { dataset, style } = paintTheme(serializeTheme(choice));
    expect(dataset).toEqual({ scheme: "light" });
    expect(style).toEqual(
      Object.fromEntries(
        Object.entries(themePaint(choice).tokens!).map(([name, color]) => [
          `--${name}`,
          color,
        ])
      )
    );
  });

  it("既定のテーマと、何も覚えていない端末には何も当てない", () => {
    expect(paintTheme(serializeTheme(DEFAULT_THEME))).toEqual(nothing);
    expect(runPrePaint(THEME_PRE_PAINT_SCRIPT, {})).toEqual(nothing);
  });

  it("前に覚えた明暗は、ライトだけを引き継ぐ", () => {
    const paint = (scheme: string) =>
      runPrePaint(THEME_PRE_PAINT_SCRIPT, {
        [LEGACY_SCHEME_STORAGE_KEY]: scheme,
      });
    expect(paint("light")).toEqual({ dataset: { scheme: "light" }, style: {} });
    expect(paint("dark")).toEqual(nothing);
    expect(paint("system")).toEqual(nothing);
  });

  it("色が 1 つでも #rrggbb でなければ、全部を捨てる", () => {
    const stored = JSON.parse(serializeTheme({ id: "rose", custom: null })) as {
      tokens: Record<string, unknown>;
    };
    for (const broken of ["red", "url(https://example.com)", 1, undefined]) {
      expect(
        paintTheme(
          JSON.stringify({
            ...stored,
            tokens: { ...stored.tokens, muted: broken },
          })
        )
      ).toEqual(nothing);
    }
    expect(paintTheme("{")).toEqual(nothing);
    expect(paintTheme('"light"')).toEqual(nothing);
  });

  it("タイルの大きさの先読みは、4 段階のどれかのときだけ当てる", () => {
    const paint = (size: string) =>
      runPrePaint(SKETCH_GRID_SIZE_PRE_PAINT_SCRIPT, {
        [SKETCH_GRID_SIZE_STORAGE_KEY]: size,
      }).dataset;
    expect(paint("l")).toEqual({ tileSize: "l" });
    expect(paint("huge")).toEqual({});
  });

  it("覚えた値が読めなくても止まらない", () => {
    const dataset = {};
    const localStorage = {
      getItem: () => {
        throw new Error("SecurityError");
      },
    };
    expect(() =>
      new Function("localStorage", "document", THEME_PRE_PAINT_SCRIPT)(
        localStorage,
        { documentElement: { dataset } }
      )
    ).not.toThrow();
  });
});
