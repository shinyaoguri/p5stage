/**
 * 帯の「情報」の行 (#541 / ADR 0083)。
 *
 * 作品ページとエディタが同じ定義から行を引くので、ここが崩れると両画面が一緒に崩れる。
 * 並び・見出し・表記に加えて、**限定公開の親の URL を出さない** (#44) ことを押さえる —
 * 公開の子のページは共有キャッシュ越しに全員へ配られる。
 */

import { describe, expect, it } from "vitest";

import {
  describeParent,
  readAboutParent,
  sketchByline,
  sketchFacts,
  visibilityDescription,
  visibilityLabel,
  type SketchAbout,
} from "../src/lib/sketches/sketch-about";

const BASE: SketchAbout = {
  ownerLogin: "alice",
  updatedAt: Date.UTC(2026, 11, 10, 3, 4),
  visibility: "public",
  aiInvolvement: "assisted",
  parent: null,
};

const byKey = (about: SketchAbout) =>
  new Map(sketchFacts(about, "ja").map((fact) => [fact.key, fact]));

describe("sketchByline", () => {
  it("作者は作者のページへリンクする", () => {
    expect(sketchByline(BASE, "ja").owner).toMatchObject({
      text: "alice",
      href: "/@alice",
    });
  });

  it("更新は時刻で、サーバでの姿は JST で書く", () => {
    const { updated } = sketchByline(BASE, "ja");
    expect(updated.time).toBe(BASE.updatedAt);
    expect(updated.text).toContain("12:04");
  });
});

describe("sketchFacts", () => {
  it("公開範囲・ライセンス・AI の関与の順に並べ、派生でなければ派生元を出さない", () => {
    expect(sketchFacts(BASE, "ja").map((fact) => fact.label)).toEqual([
      "公開範囲",
      "ライセンス",
      "AI の関与",
    ]);
  });

  it("派生元は最後に足す", () => {
    const facts = sketchFacts({ ...BASE, parent: { kind: "deleted" } }, "ja");
    expect(facts.at(-1)?.key).toBe("parent");
    expect(facts).toHaveLength(4);
  });

  it("作者と更新は行に並べない (題の下の sketchByline が持つ)", () => {
    const keys = sketchFacts(BASE, "ja").map((fact) => fact.key);
    expect(keys).not.toContain("owner");
    expect(keys).not.toContain("updated");
  });

  it("公開範囲は名前と意味を出す。限定公開は非公開ではないと断る", () => {
    expect(byKey(BASE).get("visibility")).toMatchObject({ text: "公開" });
    expect(
      byKey({ ...BASE, visibility: "unlisted" }).get("visibility")
    ).toMatchObject({
      text: "限定公開",
      title: visibilityDescription("unlisted", "ja"),
    });
    expect(visibilityLabel("unlisted", "ja")).toBe("限定公開");
  });

  it("ライセンスはどの作品でも CC BY 4.0 で、略称で外へリンクし正式名を説明に置く", () => {
    for (const about of [BASE, { ...BASE, visibility: "unlisted" as const }]) {
      const license = byKey(about).get("license");
      expect(license).toMatchObject({
        text: "CC BY 4.0",
        external: true,
        href: "https://creativecommons.org/licenses/by/4.0/",
        title: expect.stringContaining("Creative Commons Attribution 4.0"),
      });
      expect(license?.muted).toBeUndefined();
    }
  });

  it("AI の関与は作者の申告だと説明で断る。未申告は控えめにする", () => {
    expect(byKey(BASE).get("ai-involvement")).toMatchObject({
      text: "補助",
      title: expect.stringContaining("作者の申告"),
    });
    expect(
      byKey({ ...BASE, aiInvolvement: null }).get("ai-involvement")
    ).toMatchObject({ text: "未申告", muted: true });
  });
});

describe("英語 (#1311)", () => {
  it("行・説明・日付のどこにも日本語が残らない", () => {
    const about = { ...BASE, parent: { kind: "deleted" } } as const;
    const { updated } = sketchByline(about, "en");
    const shown = [...sketchFacts(about, "en"), updated]
      .flatMap((fact) => [fact.label, fact.text, fact.title ?? ""])
      .join("\n");
    expect(shown).toContain("Visibility");
    expect(shown).not.toMatch(/[\u3040-\u30ff\u4e00-\u9fff]/);
  });
});

describe("describeParent", () => {
  it("公開の親は題と作者を出し、作品ページへリンクする", () => {
    const parent = describeParent({
      id: "PARENT0000000001",
      title: "跳ねる玉",
      ownerLogin: "bob",
      visibility: "public",
    });
    expect(byKey({ ...BASE, parent }).get("parent")).toEqual({
      key: "parent",
      label: "派生元",
      text: "跳ねる玉",
      href: "/@bob/PARENT0000000001",
      suffix: " (bob) から派生",
    });
  });

  it("限定公開の親は URL も題も出さない", () => {
    const parent = describeParent({
      id: "PARENT0000000002",
      title: "ひみつ",
      ownerLogin: "bob",
      visibility: "unlisted",
    });
    expect(parent).toEqual({ kind: "unlisted" });
    const fact = byKey({ ...BASE, parent }).get("parent");
    expect(fact?.href).toBeUndefined();
    expect(JSON.stringify(fact)).not.toContain("PARENT0000000002");
    expect(JSON.stringify(fact)).not.toContain("ひみつ");
  });

  it("削除された親は消えたことだけ言う", () => {
    const parent = describeParent(null);
    expect(byKey({ ...BASE, parent }).get("parent")).toMatchObject({
      text: "派生元の作品は削除されました",
    });
  });
});

describe("readAboutParent (エディタが API の応答を読む)", () => {
  it("3 つの形を読み戻す", () => {
    const parent = {
      kind: "public",
      id: "PARENT0000000001",
      title: "跳ねる玉",
      ownerLogin: "bob",
    } as const;
    expect(readAboutParent(parent)).toEqual(parent);
    expect(readAboutParent({ kind: "unlisted" })).toEqual({ kind: "unlisted" });
    expect(readAboutParent({ kind: "deleted" })).toEqual({ kind: "deleted" });
  });

  it("形が違えば派生元を出さない (null)", () => {
    expect(readAboutParent(null)).toBeNull();
    expect(readAboutParent(undefined)).toBeNull();
    // 公開の親は id・題・作者が揃って初めてリンクにできる。1 つ欠けても出さない。
    expect(
      readAboutParent({ kind: "public", id: "X", title: "跳ねる玉" })
    ).toBeNull();
    expect(readAboutParent({ kind: "secret" })).toBeNull();
  });
});
