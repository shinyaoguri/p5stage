import { expect, test } from "@playwright/test";

const headers = { Accept: "text/markdown" };
const id = "E2EPublicSketch0";
const path = "/@e2e-author/" + id;

test("トップの Markdown は llms.txt と同じ静的な案内。ブラウザには通常の一覧", async ({
  request,
}) => {
  const guide = await request.get("/llms.txt");
  expect(guide.status()).toBe(200);
  const markdown = await request.get("/", { headers });
  expect(markdown.headers()["content-type"]).toBe(
    "text/markdown; charset=utf-8"
  );
  expect(markdown.headers().vary).toMatch(/\bAccept\b/i);
  const body = await markdown.text();
  expect(body).toBe(await guide.text());
  expect(body).toContain("# p5stage");
  expect(body).not.toMatch(/新着の作品|E2EPublicSketch0|<script/);

  const html = await request.get("/");
  expect(html.headers()["content-type"]).toContain("text/html");
  expect(html.headers().vary).toMatch(/\bAccept\b/i);
  expect(await html.text()).toContain("新着の作品");
});

test("作品は公開概要だけ。恒久リンクも同じ作品へ向く", async ({ request }) => {
  const sketch = await request.get(path, { headers });
  expect(sketch.headers()["content-type"]).toContain("text/markdown");
  const body = await sketch.text();
  expect(body).toContain("# E2E 公開スケッチ");
  expect(body).toContain("E2E のための作品です。");
  expect(body).toContain("@e2e-author");
  expect(body).toContain("CC BY 4.0");
  expect(body).not.toMatch(/E2E_SKETCH_MARKER|関連作品|履歴|Gist/);
  const head = await request.head(path, { headers });
  expect(head.headers()["content-type"]).toBe(sketch.headers()["content-type"]);
  expect(await head.text()).toBe("");
  const alias = await request.get("/s/" + id, { headers, maxRedirects: 0 });
  expect(alias.status()).toBe(302);
  expect(alias.headers().location).toBe(path);

  const html = await request.get(path, {
    headers: { Accept: "text/html, text/markdown;q=0.2" },
  });
  expect(html.headers().vary).toMatch(/\bAccept\b/i);
  expect(await html.text()).toContain("E2E_SKETCH_MARKER");
});

test("限定公開は 404。一覧・検索・過去版・スタジオは HTML に戻らず、API はそのまま", async ({
  request,
}) => {
  const unlisted = await request.get("/@e2e-author/E2EUnlistedSkt01", {
    headers,
  });
  expect(unlisted.status()).toBe(404);
  expect(await unlisted.text()).toBe("Not Found\n");
  for (const url of [
    "/explore",
    "/search?q=e2e",
    "/tags/e2e-tag",
    "/@e2e-author",
    path + "?rev=abc",
    "/studios",
    "/edit",
  ]) {
    const res = await request.get(url, { headers });
    expect(res.status(), url).toBe(406);
    expect(res.headers()["cache-control"]).toBe("no-store");
  }
  const api = await request.get("/api/auth/session", { headers });
  expect(api.headers()["content-type"]).toContain("application/json");
});
