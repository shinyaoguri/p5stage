import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import {
  MARKDOWN_RATE_PERIOD,
  negotiatePage,
  siteGuide,
} from "../src/lib/http/markdown-response";
import type { PageLocale } from "../src/lib/i18n/locale";
import type { PublicSketchSummary } from "../src/lib/sketches/store";

const id = "E2EPublicSketch0";
const path = "/@author/" + id;

const guide = { live: true, studios: true };

function setup() {
  const cache = new Map<string, Response>();
  const match = vi.fn(async (key: Request) => cache.get(key.url)?.clone());
  const put = vi.fn(async (key: Request, value: Response) => {
    cache.set(key.url, value);
  });
  const limit = vi.fn(async () => ({ success: true }));
  const load = vi.fn(async (): Promise<PublicSketchSummary | null> => ({
    login: "author",
    title: "[題](url)",
    description: "説明\n# 見出し",
  }));
  const render = vi.fn(
    async () =>
      new Response("<main>HTML</main>", {
        headers: {
          "Content-Type": "text/html",
          Vary: "Origin",
          ETag: '"html"',
        },
      })
  );
  const fetchPage = (
    pathname: string,
    accept = "text/markdown",
    method = "GET",
    page: PageLocale = { locale: "ja", base: "" }
  ) => {
    const url = new URL(pathname, "https://example.org");
    const req = new Request(url, { method, headers: { Accept: accept } });
    return negotiatePage(req, url, page, render, {
      cache: { match, put },
      limiter: { limit },
      load,
      guide,
    });
  };
  return { fetchPage, render, match, put, limit, load };
}

describe("描画前の配り分け", () => {
  it.each([
    "text/markdown",
    "text/html, Text/Markdown; charset=utf-8",
    "text/html;q=0.4, text/markdown;q=0.8",
    "text/markdown, */*",
  ])("%s ならトップの固定文だけを返す", async (accept) => {
    const { fetchPage, render, match, limit, load } = setup();
    const res = await fetchPage("/", accept);
    expect(await res.text()).toBe(siteGuide({ locale: "ja", base: "" }, guide));
    expect(res.headers.get("Vary")).toBe("Accept");
    expect(await (await fetchPage("/", accept, "HEAD")).text()).toBe("");
    for (const fn of [render, match, limit, load])
      expect(fn).not.toHaveBeenCalled();
  });

  it("出していないライブとスタジオは、案内に書かない (#1168)", () => {
    for (const page of [
      { locale: "en", base: "" },
      { locale: "ja", base: "/ja" },
    ] as const) {
      const all = siteGuide(page, guide);
      expect(all).toMatch(/live coding|ライブ制作/);
      expect(all).toMatch(/studios|スタジオ/);
      const some = siteGuide(page, { live: false, studios: false });
      expect(some).not.toMatch(/live|studio|ライブ|スタジオ/i);
      expect(some).not.toContain("${");
    }
  });

  it("案内と作品の概要を、要求の言語で返す", async () => {
    const { fetchPage } = setup();
    const get = async (pathname: string, page: PageLocale) =>
      (await fetchPage(pathname, "text/markdown", "GET", page)).text();
    const en = { locale: "en", base: "" } as const;
    const ja = { locale: "ja", base: "/ja" } as const;
    expect(await get("/", en)).toContain("[editor](https://p5stage.org/edit)");
    expect(await get("/", ja)).toContain(
      "[エディタ](https://p5stage.org/ja/edit)"
    );
    expect(await get(path, en)).toContain("\n\nBy @author\n\n");
    expect(await get(path, ja)).toContain("\n\n作者 @author\n\n");
  });

  it.each([
    "",
    "*/*",
    "text/*",
    "text/markdownx",
    "text/markdown;q=0, */*",
    "text/html, text/markdown;q=0.2",
    "text/markdown;q=bad",
    'application/json;note="a,text/markdown,b"',
  ])("%s は HTML のまま", async (accept) => {
    const { fetchPage, match, limit, load } = setup();
    const res = await fetchPage(path, accept);
    expect(res.headers.get("Vary")).toBe("Origin, Accept");
    expect(res.headers.get("ETag")).toBe('"html"');
    expect(await res.text()).toBe("<main>HTML</main>");
    for (const fn of [match, limit, load]) expect(fn).not.toHaveBeenCalled();
  });

  it("POST と対象外の Markdown は D1 を引かず、後者は HTML にも戻さない", async () => {
    const { fetchPage, render, match, limit, load } = setup();
    for (const url of [
      "/explore?before=1",
      "/search?q=test",
      path + "?rev=abc",
      "/s/" + id + "?rev=",
      "/studios/x",
    ]) {
      expect((await fetchPage(url)).status).toBe(406);
    }
    for (const url of ["/s/123", "/@bad!/" + id]) {
      expect((await fetchPage(url)).status).toBe(404);
    }
    for (const fn of [render, match, limit, load])
      expect(fn).not.toHaveBeenCalled();
    expect(
      await (await fetchPage(path, "text/markdown", "POST")).text()
    ).toContain("HTML");
  });
});

describe("公開作品のキャッシュと頻度制限", () => {
  it("GET・HEAD・恒久リンク・改名前の URL とクエリを作品 ID でまとめる", async () => {
    const { fetchPage, render, put, limit, load } = setup();
    const head = await fetchPage(path, "text/markdown", "HEAD");
    expect(await head.text()).toBe("");
    const res = await fetchPage(path + "?utm_source=a");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.text()).toContain(
      "# \\[題\\](url)\n\n作者 @author\n\n説明 \\# 見出し"
    );
    for (const alias of ["/s/", "/@old/"]) {
      const redirect = await fetchPage(alias + id);
      expect(redirect.status).toBe(302);
      expect(redirect.headers.get("Location")).toBe(path);
    }
    expect(load).toHaveBeenCalledExactlyOnceWith(id);
    expect(limit).toHaveBeenCalledOnce();
    expect(put).toHaveBeenCalledOnce();
    expect(put.mock.calls[0]?.[1].headers.get("Cache-Control")).toBe(
      "max-age=60"
    );
    expect(render).not.toHaveBeenCalled();
  });

  it("環境ごとにオリジンが違うので、ほかの環境が置いた概要を読まない (#1232)", async () => {
    const { fetchPage, load } = setup();
    for (const origin of ["https://p5stage.org", "https://dev.p5stage.org"]) {
      await fetchPage(origin + path);
      await fetchPage(origin + path);
    }
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("存在しない ID も同じ枠を使い、制限後は D1 に触れない。キャッシュは引ける", async () => {
    const { fetchPage, limit, load, put } = setup();
    await fetchPage(path);
    load.mockResolvedValue(null);
    const missing = await fetchPage("/s/abcdefghijklmnop");
    expect(missing.status).toBe(404);
    // Astro は body が null の 404 をエラーページに回し、同じ要求で再び D1 を引く。
    expect(missing.body).not.toBeNull();
    limit.mockResolvedValue({ success: false });
    const res = await fetchPage("/s/1234567890123456");
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe(String(MARKDOWN_RATE_PERIOD));
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect((await fetchPage(path)).status).toBe(200);
    expect(limit.mock.calls).toEqual(Array(3).fill([{ key: "public-sketch" }]));
    expect(load).toHaveBeenCalledTimes(2);
    expect(put).toHaveBeenCalledOnce();
  });

  it("キャッシュの障害時も上限を守り、制限の障害時は 503 にする", async () => {
    const { fetchPage, match, put, limit, load, render } = setup();
    match.mockRejectedValue(new Error());
    put.mockRejectedValue(new Error());
    limit.mockRejectedValueOnce(new Error());
    expect((await fetchPage(path)).status).toBe(503);
    expect(load).not.toHaveBeenCalled();
    expect((await fetchPage(path)).status).toBe(200);
    expect(load).toHaveBeenCalledOnce();
    expect(render).not.toHaveBeenCalled();
  });

  it("Retry-After と専用 binding の期間を揃える", () => {
    const config = readFileSync(
      new URL("../wrangler.jsonc", import.meta.url),
      "utf8"
    );
    expect(config).toMatch(
      new RegExp(
        '"MARKDOWN_RATE_LIMITER"[^}]*"period":\\s*' +
          MARKDOWN_RATE_PERIOD +
          "\\b"
      )
    );
  });
});
