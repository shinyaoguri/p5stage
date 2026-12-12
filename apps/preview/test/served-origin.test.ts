import { castRunOrigin, resolveCastRunOriginTemplate } from "@p5stage/shared";
import { describe, expect, it } from "vitest";

import { buildSecurityHeaders } from "../src/headers";
import { embedderFor } from "../src/served-origin";

const KEY = "xj4bnp4pahh6uqkbidpf3lrcem";

const WEB = "https://p5stage.example";
const CAST = "https://cast.p5stage.example";

const PRODUCTION = {
  web: WEB,
  preview: "https://preview.p5stage.example",
  sketchTemplate: "https://s-{key}.p5stage.example",
  cast: CAST,
  castRunTemplate: "https://c-{key}.p5stage.example",
};

describe("embedderFor (#662・#673)", () => {
  it("共有の実行オリジンと、作品の実行オリジンの形は受け、親は本体", () => {
    expect(embedderFor("https://preview.p5stage.example", PRODUCTION)).toBe(
      WEB
    );
    expect(embedderFor(`https://s-${KEY}.p5stage.example`, PRODUCTION)).toBe(
      WEB
    );
  });

  it("cast の使い捨ての実行オリジンの形は受け、親は cast の画面だけ", () => {
    expect(embedderFor(`https://c-${KEY}.p5stage.example`, PRODUCTION)).toBe(
      CAST
    );
  });

  it("振った使い捨てのオリジンは読み込みのたびに違い、どれも受ける", () => {
    const template = resolveCastRunOriginTemplate(
      PRODUCTION.castRunTemplate,
      { web: WEB, preview: PRODUCTION.preview, assets: null, cast: CAST },
      null
    );
    if (template === null) throw new Error("テンプレートが null");
    const a = castRunOrigin(template);
    const b = castRunOrigin(template);
    expect(a).not.toBe(b);
    expect(embedderFor(a, PRODUCTION)).toBe(CAST);
    expect(embedderFor(b, PRODUCTION)).toBe(CAST);
  });

  it("親ドメインの下のほかのホスト名は断る (ワイルドカードが拾う打ち間違いなど)", () => {
    for (const origin of [
      "https://www.p5stage.example",
      "https://cast.p5stage.example",
      "https://s-short.p5stage.example",
      "https://c-short.p5stage.example",
      `https://c-${KEY}a.p5stage.example`,
      `https://c-${KEY.slice(1)}0.p5stage.example`,
      `https://x-${KEY}.p5stage.example`,
      `https://s-${KEY}.sub.p5stage.example`,
      `https://c-${KEY}.sub.p5stage.example`,
    ]) {
      expect(embedderFor(origin, PRODUCTION), origin).toBeNull();
    }
  });

  it("cast のテンプレートが空なら c- の形は断る (作品の実行オリジンは今までどおり)", () => {
    const config = { ...PRODUCTION, castRunTemplate: "" };
    expect(embedderFor(`https://c-${KEY}.p5stage.example`, config)).toBeNull();
    expect(embedderFor(`https://s-${KEY}.p5stage.example`, config)).toBe(WEB);
  });

  it("親ドメインの外 (PR ごとの workers.dev・手元) は通し、親は本体", () => {
    expect(
      embedderFor(
        "https://pr-1-p5stage-preview.someone.workers.dev",
        PRODUCTION
      )
    ).toBe(WEB);
    expect(embedderFor("http://localhost:8788", PRODUCTION)).toBe(WEB);
  });

  it("テンプレートがどちらも空なら、どのオリジンも今までどおり通す", () => {
    expect(
      embedderFor("https://www.p5stage.example", {
        ...PRODUCTION,
        sketchTemplate: "",
        castRunTemplate: "",
      })
    ).toBe(WEB);
  });

  it("共有の実行オリジンは末尾のスラッシュがあっても同じに扱う", () => {
    expect(
      embedderFor("https://preview.p5stage.example", {
        ...PRODUCTION,
        preview: "https://preview.p5stage.example/",
      })
    ).toBe(WEB);
  });

  it.each([
    [
      "作品のテンプレートが不正",
      { sketchTemplate: "https://p5stage.example/{key}" },
    ],
    [
      "cast のテンプレートが不正",
      { castRunTemplate: "https://p5stage.example/{key}" },
    ],
    [
      "cast のテンプレートが作品と重なる",
      { castRunTemplate: "https://s-{key}.p5stage.example" },
    ],
    ["cast のオリジンが無い", { cast: "" }],
    ["cast のオリジンが本体と同じ", { cast: WEB }],
  ])("設定が不正なら止める: %s", (_, override) => {
    expect(() =>
      embedderFor("https://preview.p5stage.example", {
        ...PRODUCTION,
        ...override,
      })
    ).toThrow();
  });
});

describe("使い捨てのオリジンの応答 (#673)", () => {
  it("埋め込めるのは cast の画面だけで、本体とは別のエージェントクラスタに分ける", () => {
    const parent = embedderFor(`https://c-${KEY}.p5stage.example`, PRODUCTION);
    if (parent === null) throw new Error("断られた");
    const headers = buildSecurityHeaders(parent);
    expect(headers.get("Content-Security-Policy")).toBe(
      `frame-ancestors ${CAST}`
    );
    expect(headers.get("Origin-Agent-Cluster")).toBe("?1");
  });
});
