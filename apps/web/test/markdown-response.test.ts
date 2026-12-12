import { describe, expect, it } from "vitest";

import { negotiatePage } from "../src/lib/http/markdown-response";
import { pageMarkdown } from "../src/lib/http/page-markdown";

const html = "<main><h1>題</h1></main>";

function page() {
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      Vary: "Origin",
      ETag: '"original"',
      "Content-Length": "25",
    },
  });
}

function request(accept: string, method = "GET") {
  return new Request("https://example.org/", {
    method,
    headers: { Accept: accept },
  });
}

describe("公開ページの配り分け", () => {
  it.each([
    "text/markdown",
    "text/html, Text/Markdown; charset=utf-8",
    "text/html;q=0.4, text/markdown;q=0.8",
    "text/markdown, */*",
  ])("%s なら Markdown にし、元の本文に依るヘッダーを外す", async (accept) => {
    const res = await negotiatePage(request(accept), page());
    expect(await res.text()).toBe("# 題\n");
    expect(res.headers.get("Vary")).toBe("Origin, Accept");
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.has("ETag")).toBe(false);
    expect(res.headers.has("Content-Length")).toBe(false);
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
  ])("%s なら HTML を維持する", async (accept) => {
    const res = await negotiatePage(request(accept), page());
    expect(res.headers.get("Vary")).toBe("Origin, Accept");
    expect(res.headers.get("ETag")).toBe('"original"');
    expect(await res.text()).toBe(html);
  });

  it("POST・エラー・JSON は触らない", async () => {
    const get = request("text/markdown");
    const post = request("text/markdown", "POST");
    const original = page();
    expect(await negotiatePage(post, original)).toBe(original);
    for (const res of [
      Response.json({}),
      new Response(html, {
        status: 404,
        headers: { "Content-Type": "text/html" },
      }),
    ]) {
      expect(await negotiatePage(get, res)).toBe(res);
    }
  });
});

describe("本文の Markdown", () => {
  it("見出しとカードを残し、共通の帯・操作部品・隠れた要素は載せない", () => {
    expect(
      pageMarkdown(`
      <header>メニュー</header><main><header><h1>題 &amp; 名</h1></header>
      <script>script</script><style>style</style><nav>移動</nav><button>操作</button>
      <p hidden>非表示</p><span aria-hidden="true">飾り</span>
      <ul><li><a href="/work"><h3>作品</h3><p>@user</p></a></li></ul>
      </main><footer>末尾</footer>`)
    ).toBe("# 題 & 名\n\n- [作品 @user](/work)\n");
  });

  it("隣り合うリンクを区切り、CSS で隠した表示はページの指定に従って除く", () => {
    expect(
      pageMarkdown(
        '<main><p data-markdown-ignore>ライブ</p><a href="/a">前</a><a href="/b">次</a></main>'
      )
    ).toBe("[前](/a) [次](/b)\n");
  });

  it("タグ名と件数を分け、作品情報の項目と値を対にする", () => {
    expect(
      pageMarkdown(
        '<main><a href="/tag">#tag<span>3</span></a><dl><dt>公開範囲</dt><dd>公開</dd></dl></main>'
      )
    ).toBe("[#tag 3](/tag)\n\n- 公開範囲 公開\n");
  });

  it("本文のリンク記法をエスケープし、コードの改行とバッククォートを保つ", () => {
    const code = "x < y\n\n\n  ```";
    expect(
      pageMarkdown(
        "<main><p>[題](url)</p><pre>x &lt; y\n\n\n  ```</pre></main>"
      )
    ).toBe("\\[題\\](url)\n\n````\n" + code + "\n````\n");
  });
});
