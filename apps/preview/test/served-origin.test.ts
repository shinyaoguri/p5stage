import { describe, expect, it } from "vitest";

import { servesOrigin } from "../src/served-origin";

const KEY = "xj4bnp4pahh6uqkbidpf3lrcem";

const PRODUCTION = {
  web: "https://p5stage.example",
  preview: "https://preview.p5stage.example",
  sketchTemplate: "https://s-{key}.p5stage.example",
};

describe("servesOrigin (#662)", () => {
  it("共有の実行オリジンと、作品の実行オリジンの形は受ける", () => {
    expect(servesOrigin("https://preview.p5stage.example", PRODUCTION)).toBe(
      true
    );
    expect(servesOrigin(`https://s-${KEY}.p5stage.example`, PRODUCTION)).toBe(
      true
    );
  });

  it("親ドメインの下のほかのホスト名は断る (ワイルドカードが拾う打ち間違いなど)", () => {
    for (const origin of [
      "https://www.p5stage.example",
      "https://cast.p5stage.example",
      "https://s-short.p5stage.example",
      `https://s-${KEY}.sub.p5stage.example`,
    ]) {
      expect(servesOrigin(origin, PRODUCTION), origin).toBe(false);
    }
  });

  it("親ドメインの外 (PR ごとの workers.dev・手元) は通す", () => {
    expect(
      servesOrigin(
        "https://pr-1-p5stage-preview.someone.workers.dev",
        PRODUCTION
      )
    ).toBe(true);
    expect(servesOrigin("http://localhost:8788", PRODUCTION)).toBe(true);
  });

  it("テンプレートが空なら、どのオリジンも今までどおり通す", () => {
    expect(
      servesOrigin("https://www.p5stage.example", {
        ...PRODUCTION,
        sketchTemplate: "",
      })
    ).toBe(true);
  });

  it("共有の実行オリジンは末尾のスラッシュがあっても同じに扱う", () => {
    expect(
      servesOrigin("https://preview.p5stage.example", {
        ...PRODUCTION,
        preview: "https://preview.p5stage.example/",
      })
    ).toBe(true);
  });

  it("テンプレートが不正なら止める", () => {
    expect(() =>
      servesOrigin("https://preview.p5stage.example", {
        ...PRODUCTION,
        sketchTemplate: "https://p5stage.example/{key}",
      })
    ).toThrow();
  });
});
