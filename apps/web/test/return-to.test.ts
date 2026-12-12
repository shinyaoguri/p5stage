/**
 * ログイン後の戻り先 (`next`) の検査。
 *
 * 外から来た値を `Location` に載せる経路なので、**別オリジンへ出る値を 1 つも通さない**ことを
 * 見る。弾いた値は呼び出し側が既定の戻り先へ倒す。
 */

import { describe, expect, it } from "vitest";

import {
  buildLoginHref,
  MAX_RETURN_TO_LENGTH,
  sanitizeReturnTo,
} from "../src/lib/session/return-to";

describe("sanitizeReturnTo", () => {
  it("同一オリジンのパスはクエリとフラグメントごと通す", () => {
    expect(sanitizeReturnTo("/@alice/AbCdEfGhIjKlMnOp")).toBe(
      "/@alice/AbCdEfGhIjKlMnOp"
    );
    expect(sanitizeReturnTo("/edit?tab=files#top")).toBe("/edit?tab=files#top");
    expect(sanitizeReturnTo("/")).toBe("/");
  });

  it.each([
    ["外部の絶対 URL", "https://evil.example/"],
    ["プロトコル相対", "//evil.example/path"],
    ["バックスラッシュのプロトコル相対", "/\\evil.example"],
    ["javascript: スキーム", "javascript:alert(1)"],
    ["data: スキーム", "data:text/html,hi"],
    ["相対パス", "edit"],
    ["空", ""],
    ["タブを挟んだプロトコル相対", "/\t/evil.example"],
    ["改行を挟んだプロトコル相対", "/\n/evil.example"],
    ["ログインのエンドポイントそのもの", "/api/auth/login?next=/"],
  ])("%s は弾く", (_label, raw) => {
    expect(sanitizeReturnTo(raw)).toBeNull();
  });

  it("値が無ければ弾く", () => {
    expect(sanitizeReturnTo(null)).toBeNull();
    expect(sanitizeReturnTo(undefined)).toBeNull();
  });

  it("上限ちょうどは通し、1 文字でも超えたら弾く", () => {
    const atLimit = `/${"a".repeat(MAX_RETURN_TO_LENGTH - 1)}`;
    expect(sanitizeReturnTo(atLimit)).toBe(atLimit);
    expect(sanitizeReturnTo(`${atLimit}a`)).toBeNull();
  });
});

describe("buildLoginHref", () => {
  it("今のパスを next に載せる", () => {
    const href = buildLoginHref("/@alice/AbCdEfGhIjKlMnOp?x=1");
    const url = new URL(href, "https://p5stage.org");
    expect(url.pathname).toBe("/api/auth/login");
    expect(url.searchParams.get("next")).toBe("/@alice/AbCdEfGhIjKlMnOp?x=1");
  });

  it("通せないパスなら next を付けない", () => {
    expect(buildLoginHref("//evil.example")).toBe("/api/auth/login");
  });
});

describe("sanitizeReturnTo で名指しで許したオリジン (cast — #673)", () => {
  const CAST = "https://cast.p5stage.org";

  it("許したオリジンの絶対 URL は正規化して通す", () => {
    expect(sanitizeReturnTo(`${CAST}/`, [CAST])).toBe(`${CAST}/`);
    expect(sanitizeReturnTo(`${CAST}`, [CAST])).toBe(`${CAST}/`);
    expect(sanitizeReturnTo(`${CAST}/x?y=1#z`, [CAST])).toBe(`${CAST}/x?y=1#z`);
  });

  it("許していなければ cast の絶対 URL も弾く (今までどおり)", () => {
    expect(sanitizeReturnTo(`${CAST}/`)).toBeNull();
  });

  it.each([
    ["別のホスト", "https://evil.example/"],
    ["親ドメインを足した偽物", "https://cast.p5stage.org.evil.example/"],
    [
      "利用者情報で見た目を偽ったもの",
      "https://cast.p5stage.org@evil.example/",
    ],
    ["利用者情報付きの本物", "https://user:pass@cast.p5stage.org/"],
    ["スキームが違う", "http://cast.p5stage.org/"],
    ["ポートが違う", "https://cast.p5stage.org:8443/"],
    ["バックスラッシュ", "https://cast.p5stage.org\\@evil.example/"],
    ["制御文字", "https://cast.p5stage.org/\n"],
    ["javascript:", "javascript:alert(1)"],
    ["実行オリジン", "https://c-xj4bnp4pahh6uqkbidpf3lrcem.p5stage.org/"],
  ])("ほかは弾く: %s", (_, raw) => {
    expect(sanitizeReturnTo(raw, [CAST])).toBeNull();
  });

  it("長さの上限は絶対 URL にも効く", () => {
    const long = `${CAST}/${"a".repeat(MAX_RETURN_TO_LENGTH)}`;
    expect(sanitizeReturnTo(long, [CAST])).toBeNull();
  });

  it("パスは今までどおり通す", () => {
    expect(sanitizeReturnTo("/edit", [CAST])).toBe("/edit");
  });
});
