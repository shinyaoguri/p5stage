import { describe, expect, it } from "vitest";

import {
  OriginConfigError,
  SKETCH_KEY_LENGTH,
  disposableKey,
  disposableOrigin,
  isCastRunOrigin,
  isSketchOrigin,
  resolveCastOrigin,
  resolveCastRunOriginTemplate,
  resolveOrigins,
  resolveSketchOriginTemplate,
  sketchOrigin,
  sketchOriginKey,
  underSketchOriginParent,
} from "../src/origins";

describe("resolveOrigins", () => {
  it("web と preview が別オリジンなら受け入れる", () => {
    expect(
      resolveOrigins({
        web: "https://p5stage.example",
        preview: "https://preview.p5stage.example",
      })
    ).toEqual({
      web: "https://p5stage.example",
      preview: "https://preview.p5stage.example",
      assets: null,
    });
  });

  it("パス・クエリ・末尾スラッシュを落としてオリジンに正規化する", () => {
    expect(
      resolveOrigins({
        web: "https://p5stage.example/",
        preview: "https://preview.p5stage.example/run?x=1",
      })
    ).toEqual({
      web: "https://p5stage.example",
      preview: "https://preview.p5stage.example",
      assets: null,
    });
  });

  it("ポートが違えば別オリジンとして扱う (ローカル開発の構成)", () => {
    expect(
      resolveOrigins({
        web: "http://localhost:4321",
        preview: "http://localhost:8788",
      })
    ).toEqual({
      web: "http://localhost:4321",
      preview: "http://localhost:8788",
      assets: null,
    });
  });

  it("アセットのオリジンも受け入れる (ADR 0014)", () => {
    expect(
      resolveOrigins({
        web: "https://p5stage.example",
        preview: "https://preview.p5stage.example",
        assets: "https://assets.p5stage.example/",
      })
    ).toEqual({
      web: "https://p5stage.example",
      preview: "https://preview.p5stage.example",
      assets: "https://assets.p5stage.example",
    });
  });

  // 実行環境 (preview Worker) は配信先を知らないまま動く。
  it.each([undefined, null])(
    "アセットのオリジンを渡さなければ null (%j)",
    (assets) => {
      expect(
        resolveOrigins({
          web: "https://p5stage.example",
          preview: "https://preview.p5stage.example",
          assets,
        }).assets
      ).toBeNull();
    }
  );

  // 他者がアップロードした中身を、本体からも実行環境からも配らない (ADR 0014)。
  it.each(["https://p5stage.example", "https://preview.p5stage.example"])(
    "アセットが本体・実行環境と同じオリジンなら拒否する (%s)",
    (assets) => {
      expect(() =>
        resolveOrigins({
          web: "https://p5stage.example",
          preview: "https://preview.p5stage.example",
          assets,
        })
      ).toThrow(OriginConfigError);
    }
  );

  it("アセットのオリジンが不正なら拒否する", () => {
    expect(() =>
      resolveOrigins({
        web: "https://p5stage.example",
        preview: "https://preview.p5stage.example",
        assets: "javascript:alert(1)",
      })
    ).toThrow(OriginConfigError);
  });

  it("同一オリジンを拒否する (要件 5.1 の別オリジン実行)", () => {
    expect(() =>
      resolveOrigins({
        web: "https://p5stage.example",
        preview: "https://p5stage.example/preview",
      })
    ).toThrow(OriginConfigError);
  });

  // 未設定の環境変数は空文字や空白として届くので、URL 解析より前に固有の理由で落とす。
  it.each(["", "   "])("空の値を「空です」として拒否する (%j)", (value) => {
    expect(() =>
      resolveOrigins({ web: value, preview: "https://preview.p5stage.example" })
    ).toThrow(/オリジンが空です/);
  });

  it("URL として不正な値を拒否する", () => {
    expect(() =>
      resolveOrigins({
        web: "p5stage.example",
        preview: "https://preview.p5stage.example",
      })
    ).toThrow(OriginConfigError);
  });

  it("http / https 以外のスキームを拒否する", () => {
    expect(() =>
      resolveOrigins({
        web: "https://p5stage.example",
        preview: "javascript:alert(1)",
      })
    ).toThrow(OriginConfigError);
  });
});

describe("sketchOriginKey (#628)", () => {
  it("26 文字の小文字の base32 で、同じ ID からは同じ鍵", async () => {
    const key = await sketchOriginKey("AuxSmmzeAZjeHAZ6");
    expect(key).toMatch(/^[a-z2-7]{26}$/);
    expect(key).toHaveLength(SKETCH_KEY_LENGTH);
    expect(await sketchOriginKey("AuxSmmzeAZjeHAZ6")).toBe(key);
  });

  it("大文字と小文字だけが違う ID は別の鍵になる", async () => {
    expect(await sketchOriginKey("AuxSmmzeAZjeHAZ6")).not.toBe(
      await sketchOriginKey("auxsmmzeazjehaz6")
    );
  });

  it("SHA-256 の先頭 128 bit を base32 にした値 (ID は含まない)", async () => {
    // SHA-256("abc") = ba7816bf 8f01cfea 4141 40de 5dae 2223 ...
    // 先頭 16 バイトを RFC 4648 の base32 にして小文字にしたもの (Python の
    // base64.b32encode で別に求めた値)。
    expect(await sketchOriginKey("abc")).toBe("xj4bnp4pahh6uqkbidpf3lrcem");
  });
});

describe("resolveSketchOriginTemplate (#628)", () => {
  const origins = resolveOrigins({
    web: "https://p5stage.example",
    preview: "https://preview.p5stage.example",
    assets: "https://assets.p5stage.example",
  });

  it("空なら null (作品ごとに分けない)", () => {
    expect(resolveSketchOriginTemplate("", origins)).toBeNull();
    expect(resolveSketchOriginTemplate("  ", origins)).toBeNull();
    expect(resolveSketchOriginTemplate(undefined, origins)).toBeNull();
  });

  it("テンプレートと CSP に足す値を返す", () => {
    expect(
      resolveSketchOriginTemplate("https://s-{key}.p5stage.example/", origins)
    ).toEqual({
      template: "https://s-{key}.p5stage.example",
      source: "https://*.p5stage.example",
    });
  });

  it("ポートのある手元の値も扱う", () => {
    expect(
      resolveSketchOriginTemplate(
        "http://s-{key}.localhost:8791",
        resolveOrigins({
          web: "http://localhost:8790",
          preview: "http://localhost:8791",
        })
      )
    ).toEqual({
      template: "http://s-{key}.localhost:8791",
      source: "http://*.localhost:8791",
    });
  });

  it.each([
    ["鍵の場所が無い", "https://s.p5stage.example"],
    ["鍵の場所が 2 つ", "https://{key}-{key}.p5stage.example"],
    ["先頭のラベルではない", "https://s.{key}.p5stage.example"],
    ["ホスト名ではなくパスにある", "https://s.p5stage.example/{key}"],
    ["ドメインの無い 1 段のホスト名", "https://{key}"],
    ["http(s) ではない", "ftp://s-{key}.p5stage.example"],
  ])("不正な値は投げる: %s", (_, template) => {
    expect(() => resolveSketchOriginTemplate(template, origins)).toThrow(
      OriginConfigError
    );
  });
});

describe("sketchOrigin (#628)", () => {
  it("鍵を入れたオリジンを返す", async () => {
    const template = resolveSketchOriginTemplate(
      "https://s-{key}.p5stage.example",
      resolveOrigins({
        web: "https://p5stage.example",
        preview: "https://preview.p5stage.example",
      })
    );
    if (template === null) throw new Error("テンプレートが null");
    expect(await sketchOrigin(template, "abc")).toBe(
      "https://s-xj4bnp4pahh6uqkbidpf3lrcem.p5stage.example"
    );
  });
});

describe("作品の実行オリジンの判定 (#662)", () => {
  const origins = resolveOrigins({
    web: "https://p5stage.example",
    preview: "https://preview.p5stage.example",
  });
  const template = resolveSketchOriginTemplate(
    "https://s-{key}.p5stage.example",
    origins
  );
  const local = resolveSketchOriginTemplate("http://s-{key}.localhost:8788", {
    web: "http://localhost:4321",
    preview: "http://localhost:8788",
    assets: null,
  });
  if (template === null || local === null) {
    throw new Error("テンプレートが null");
  }

  it("鍵から作ったオリジンは作品の実行オリジンの形", async () => {
    expect(isSketchOrigin(template, await sketchOrigin(template, "abc"))).toBe(
      true
    );
    expect(isSketchOrigin(local, await sketchOrigin(local, "abc"))).toBe(true);
  });

  it("鍵の長さ・字母・前後が違うものは認めない", () => {
    const key = "xj4bnp4pahh6uqkbidpf3lrcem";
    expect(isSketchOrigin(template, `https://s-${key}.p5stage.example`)).toBe(
      true
    );
    // 1 文字短い・長い
    expect(
      isSketchOrigin(template, `https://s-${key.slice(1)}.p5stage.example`)
    ).toBe(false);
    expect(isSketchOrigin(template, `https://s-${key}a.p5stage.example`)).toBe(
      false
    );
    // base32 に無い字 (0・1・8・9 と大文字)
    expect(
      isSketchOrigin(template, `https://s-${key.slice(1)}0.p5stage.example`)
    ).toBe(false);
    expect(
      isSketchOrigin(template, `https://s-${key.slice(1)}A.p5stage.example`)
    ).toBe(false);
    // 前後が違う (接頭辞・スキーム・親ドメイン・ポート)
    expect(isSketchOrigin(template, `https://x-${key}.p5stage.example`)).toBe(
      false
    );
    expect(isSketchOrigin(template, `http://s-${key}.p5stage.example`)).toBe(
      false
    );
    expect(isSketchOrigin(template, `https://s-${key}.evil.example`)).toBe(
      false
    );
    expect(isSketchOrigin(local, `http://s-${key}.localhost:8787`)).toBe(false);
    // 別の親ドメインの下へ入れ子にしたもの
    expect(
      isSketchOrigin(template, `https://s-${key}.p5stage.example.evil.example`)
    ).toBe(false);
  });

  it("親ドメインの下にあるかは、ワイルドカードが覆う範囲で決める", () => {
    expect(
      underSketchOriginParent(template, "https://www.p5stage.example")
    ).toBe(true);
    expect(
      underSketchOriginParent(template, "https://a.b.p5stage.example")
    ).toBe(true);
    expect(
      underSketchOriginParent(template, "https://preview.p5stage.example")
    ).toBe(true);
    // 親ドメインそのもの・別のドメイン・別のスキーム
    expect(underSketchOriginParent(template, "https://p5stage.example")).toBe(
      false
    );
    expect(underSketchOriginParent(template, "https://xp5stage.example")).toBe(
      false
    );
    expect(
      underSketchOriginParent(template, "http://www.p5stage.example")
    ).toBe(false);
    expect(
      underSketchOriginParent(
        template,
        "https://p5stage-preview.someone.workers.dev"
      )
    ).toBe(false);
    // ポートまで含めて比べる
    expect(underSketchOriginParent(local, "http://www.localhost:8788")).toBe(
      true
    );
    expect(underSketchOriginParent(local, "http://localhost:8788")).toBe(false);
    expect(underSketchOriginParent(local, "http://www.localhost:8787")).toBe(
      false
    );
  });
});

describe("cast のオリジン (#673)", () => {
  const origins = resolveOrigins({
    web: "https://p5stage.example",
    preview: "https://preview.p5stage.example",
    assets: "https://assets.p5stage.example",
  });
  const sketch = resolveSketchOriginTemplate(
    "https://s-{key}.p5stage.example",
    origins
  );
  const cast = resolveCastOrigin("https://cast.p5stage.example/", origins);
  const withCast = { ...origins, cast };

  it("cast のオリジンを正規化して返す", () => {
    expect(cast).toBe("https://cast.p5stage.example");
  });

  it.each([
    ["本体", "https://p5stage.example"],
    ["共有の実行オリジン", "https://preview.p5stage.example"],
    ["アセット", "https://assets.p5stage.example"],
  ])("cast が%sと同じなら投げる", (_, value) => {
    expect(() => resolveCastOrigin(value, origins)).toThrow(OriginConfigError);
  });

  it("使い捨ての実行オリジンのテンプレートを返す", () => {
    expect(
      resolveCastRunOriginTemplate(
        "https://c-{key}.p5stage.example",
        withCast,
        sketch
      )
    ).toEqual({
      template: "https://c-{key}.p5stage.example",
      source: "https://*.p5stage.example",
    });
    expect(resolveCastRunOriginTemplate("", withCast, sketch)).toBeNull();
  });

  it("作品の実行オリジンのテンプレートと重なる形は投げる", () => {
    for (const template of [
      "https://s-{key}.p5stage.example",
      // 同じ形を別に書いたもの (末尾のスラッシュ)
      "https://s-{key}.p5stage.example/",
    ]) {
      expect(
        () => resolveCastRunOriginTemplate(template, withCast, sketch),
        template
      ).toThrow(OriginConfigError);
    }
  });

  it("cast のオリジンそのものになる形は投げる", () => {
    expect(() =>
      resolveCastRunOriginTemplate(
        "https://{key}.p5stage.example",
        {
          ...withCast,
          cast: `https://${"a".repeat(SKETCH_KEY_LENGTH)}.p5stage.example`,
        },
        sketch
      )
    ).toThrow(OriginConfigError);
  });

  it("鍵は読み込みのたびに違い、作品の鍵と同じ形 (26 文字の小文字の base32)", () => {
    const keys = new Set(Array.from({ length: 50 }, () => disposableKey()));
    expect(keys.size).toBe(50);
    for (const key of keys) {
      expect(key).toMatch(new RegExp(`^[a-z2-7]{${SKETCH_KEY_LENGTH}}$`));
    }
  });

  it("振ったオリジンは cast の実行オリジンの形で、作品の実行オリジンの形ではない", () => {
    const template = resolveCastRunOriginTemplate(
      "https://c-{key}.p5stage.example",
      withCast,
      sketch
    );
    if (template === null || sketch === null) throw new Error("null");
    const a = disposableOrigin(template);
    const b = disposableOrigin(template);
    expect(a).not.toBe(b);
    expect(isCastRunOrigin(template, a)).toBe(true);
    expect(isSketchOrigin(sketch, a)).toBe(false);
  });
});
