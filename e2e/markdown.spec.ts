import { expect, test } from "@playwright/test";

import { WEB_ORIGIN } from "./origins";

const headers = { Accept: "text/markdown" };

test("トップは同じ URL で Markdown と HTML を配り分ける", async ({
  request,
}) => {
  const url = WEB_ORIGIN + "/";
  const markdown = await request.get(url, { headers });
  expect(markdown.status()).toBe(200);
  expect(markdown.headers()["content-type"]).toBe(
    "text/markdown; charset=utf-8"
  );
  expect(markdown.headers().vary).toMatch(/\bAccept\b/i);
  expect(markdown.headers()["content-security-policy"]).toContain(
    "default-src"
  );
  const body = await markdown.text();
  expect(body).toContain("# p5.js を書いて、");
  expect(body).toContain("[作品を見る](/explore)");
  expect(body).toContain("## 新着の作品");
  expect(body).not.toMatch(/<(?:html|script|style|svg)\b/i);

  const head = await request.head(url, { headers });
  expect(head.headers()["content-type"]).toBe(
    markdown.headers()["content-type"]
  );
  expect(await head.text()).toBe("");

  const html = await request.get(url);
  expect(html.headers()["content-type"]).toContain("text/html");
  expect(html.headers().vary).toMatch(/\bAccept\b/i);
  expect(await html.text()).toContain("<main");
});

test("公開作品ではコードを読め、限定公開は HTML のまま", async ({
  request,
}) => {
  const author = WEB_ORIGIN + "/@e2e-author/";
  const sketch = await request.get(author + "E2EPublicSketch0", { headers });
  expect(sketch.headers()["content-type"]).toContain("text/markdown");
  const body = await sketch.text();
  expect(body).toContain("# E2E 公開スケッチ");
  expect(body).toContain("E2E_SKETCH_MARKER");
  expect(body).not.toContain("作者にだけ見えます");

  const unlisted = await request.get(author + "E2EUnlistedSkt01", { headers });
  expect(unlisted.status()).toBe(200);
  expect(unlisted.headers()["content-type"]).toContain("text/html");
  expect(unlisted.headers()["cache-control"]).toContain("private");
});

test("一覧・検索・作者・規約にも同じ配り分けが効く", async ({ request }) => {
  for (const path of [
    "/explore",
    "/explore/studios",
    "/search?q=e2e",
    "/tags/e2e-tag",
    "/@e2e-author",
    "/terms",
    "/privacy",
  ]) {
    const res = await request.get(path, { headers });
    expect(res.status(), path).toBe(200);
    expect(res.headers()["content-type"], path).toContain("text/markdown");
    expect(await res.text(), path).toMatch(/^# .+/m);
  }

  const api = await request.get("/api/auth/session", { headers });
  expect(api.headers()["content-type"]).toContain("application/json");
});
