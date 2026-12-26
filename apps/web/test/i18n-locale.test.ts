/** 言語と URL の対応 (#1310 / ADR 0971)。 */

import { describe, expect, it } from "vitest";

import { hasLocale, localePath, splitLocale } from "../src/lib/i18n/locale";
import { localizeLocation } from "../src/lib/i18n/response";
import { requestedLocale, serveLocalized } from "../src/lib/i18n/routing";
import { siteMessages } from "../src/lib/i18n/site";

describe("splitLocale", () => {
  it.each([
    ["/", "en", "", "/"],
    ["/@ja/abc", "en", "", "/@ja/abc"],
    ["/japan", "en", "", "/japan"],
    ["/ja", "ja", "/ja", "/"],
    ["/ja/", "ja", "/ja", "/"],
    ["/ja/@someone/abc", "ja", "/ja", "/@someone/abc"],
    ["/ja/edit", "ja", "/ja", "/edit"],
  ])("%s は %s", (path, locale, base, pathname) => {
    expect(splitLocale(path)).toEqual({ locale, base, pathname });
  });

  it.each([
    "/ja/api/sketches",
    "/ja/api",
    "/ja/a/abc/x.png",
    "/ja/t/abc/1",
    "/ja/cast",
    "/ja/_astro/x.js",
    "/ja/robots.txt",
    "/ja/llms.txt",
    "/ja//evil.example/x",
  ])("画面でないものには言語を付けられない: %s", (path) => {
    expect(splitLocale(path)).toBeNull();
  });
});

describe("localePath", () => {
  it.each([
    ["/", "/ja/"],
    ["/?a=1#b", "/ja/?a=1#b"],
    ["/explore?sort=live", "/ja/explore?sort=live"],
    ["/@someone/abc#code", "/ja/@someone/abc#code"],
    ["/tags/ja", "/ja/tags/ja"],
    // もう付いているもの。
    ["/ja", "/ja"],
    ["/ja/edit", "/ja/edit"],
    // 画面でないもの・外のもの。
    ["/api/auth/login?next=/edit", "/api/auth/login?next=/edit"],
    ["/favicon.svg", "/favicon.svg"],
    ["/licenses/lucide.txt", "/licenses/lucide.txt"],
    ["//evil.example/x", "//evil.example/x"],
    ["https://github.com/", "https://github.com/"],
    ["#main", "#main"],
  ])("%s → %s", (path, expected) => {
    expect(localePath("/ja", path)).toBe(expected);
    expect(localePath("", path)).toBe(path);
  });

  it("付けて外すと元に戻る", () => {
    for (const path of ["/", "/explore", "/@someone/abc"]) {
      expect(hasLocale(path)).toBe(true);
      expect(splitLocale(localePath("/ja", path))?.pathname).toBe(path);
    }
  });
});

it("転送先は、同じオリジンの画面にだけ言語を付ける", () => {
  const to = (location: string) =>
    localizeLocation(location, "/ja", "https://p5stage.org");
  expect(to("/@a/b")).toBe("/ja/@a/b");
  expect(to("https://p5stage.org/@a/b?rev=1")).toBe(
    "https://p5stage.org/ja/@a/b?rev=1"
  );
  expect(to("https://p5stage.org.evil.example/x")).toBe(
    "https://p5stage.org.evil.example/x"
  );
  expect(to("https://github.com/x")).toBe("https://github.com/x");
});

it("辞書は言語ごとの文言を返す", () => {
  expect(siteMessages("en").searchFor("neon")).toBe(
    "Search sketches for “neon”"
  );
  expect(siteMessages("ja").searchFor("neon")).toBe("「neon」で作品を検索");
});

describe("serveLocalized", () => {
  /** 描く側に届いた URL と言語。 */
  async function rendered(
    path: string,
    offered: boolean,
    headers: Record<string, string> = {}
  ) {
    let seen: unknown;
    const response = await serveLocalized(
      new Request(`https://p5stage.org${path}`, { headers }),
      offered,
      (request) => {
        const url = new URL(request.url);
        seen = [url.pathname + url.search, requestedLocale(request)];
        return Promise.resolve(
          new Response(null, { status: 302, headers: { Location: "/@a/b" } })
        );
      }
    );
    return { seen, location: response.headers.get("Location") };
  }
  const EN = { locale: "en", base: "", bilingual: true };
  const JA = { locale: "ja", base: "/ja", bilingual: true };
  const ONLY = { locale: "ja", base: "", bilingual: false };

  it("言語を外した URL で描き、転送先に付け直す", async () => {
    expect(await rendered("/ja/s/x?rev=1", true)).toEqual({
      seen: ["/s/x?rev=1", JA],
      location: "/ja/@a/b",
    });
    expect(await rendered("/s/x?rev=1", true)).toEqual({
      seen: ["/s/x?rev=1", EN],
      location: "/@a/b",
    });
  });

  it("提供していない環境では、パスも言語も変えない", async () => {
    expect((await rendered("/s/x", false)).seen).toEqual(["/s/x", ONLY]);
    expect((await rendered("/ja/s/x", false)).seen).toEqual(["/ja/s/x", ONLY]);
  });

  it("/ja の下の API は、API として扱わない", async () => {
    expect((await rendered("/ja/api/health", true)).seen).toEqual([
      "/ja/api/health",
      ONLY,
    ]);
  });

  it("外から送られた言語のヘッダーを信用しない", async () => {
    const forged = { "X-P5stage-Locale": "en" };
    expect((await rendered("/", false, forged)).seen).toEqual(["/", ONLY]);
    expect((await rendered("/ja/", true, forged)).seen).toEqual(["/", JA]);
  });
});
