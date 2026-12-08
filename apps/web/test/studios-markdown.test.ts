/**
 * スタジオの説明の Markdown (#274 / ADR 0056)。
 *
 * 描いた HTML はそのままページに入る (`set:html`)。後段のサニタイザは置かないので、
 * **書き手が要素・属性・スキームを差し込めない**ことをここで固定する。
 */

import { describe, expect, it } from "vitest";

import {
  embedOf,
  LINK_REL,
  renderDescription,
} from "../src/lib/studios/markdown";

const render = (text: string, headingBase = 3): string =>
  renderDescription(text, { headingBase });

/** 描いた HTML を DOM にせず、出てきた開きタグの名前だけを取り出す。 */
function tagsOf(html: string): string[] {
  return [...html.matchAll(/<([a-z0-9]+)[\s>]/g)].map(
    (match) => match[1] ?? ""
  );
}

describe("生の HTML と差し込み", () => {
  it("生の HTML は文字として出す", () => {
    const html = render(
      "<script>alert(1)</script>\n<img src=x onerror=alert(1)>\n<iframe src=https://example.com></iframe>"
    );
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    // 書かれた URL がリンクになるのはよい。要素として出るのは記法の分だけ。
    expect(tagsOf(html)).not.toContain("script");
    expect(tagsOf(html)).not.toContain("img");
    expect(tagsOf(html)).not.toContain("iframe");
  });

  it("リンクの行き先から属性を差し込めない", () => {
    const html = render('[x](https://a.example/" onclick="alert(1))');
    expect(html).not.toContain('" onclick="');
    expect(html).toContain("&quot; onclick=&quot;");
  });

  it("画像の説明から属性を差し込めない", () => {
    const html = render('![" onerror="alert(1)](https://i.example/a.png)');
    expect(html).not.toContain('" onerror="');
    expect(html).toContain('alt="&quot; onerror=&quot;alert(1)"');
  });

  it("コードブロックの中身はエスケープする", () => {
    expect(render("```js\n<b>x</b>\n```")).toContain(
      '<pre><code class="language-js">&lt;b&gt;x&lt;/b&gt;\n</code></pre>'
    );
  });
});

describe("リンク", () => {
  it("http / https / mailto だけをリンクにし、rel を付ける", () => {
    const html = render(
      "[a](https://a.example) [b](http://b.example) [c](mailto:c@example.com)"
    );
    expect(html.match(/<a /g)).toHaveLength(3);
    expect(html.match(new RegExp(`rel="${LINK_REL}"`, "g"))).toHaveLength(3);
  });

  it.each([
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "  javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "/studios/abc",
    "//evil.example/",
  ])("%s はリンクにしない", (href) => {
    const html = render(`[x](${href})`);
    expect(html).not.toContain("<a ");
  });

  it("書かれた URL もリンクになる", () => {
    expect(render("見て https://example.com/a")).toContain(
      `<a href="https://example.com/a" rel="${LINK_REL}">https://example.com/a</a>`
    );
  });
});

describe("画像と動画", () => {
  it("https の画像は、読んだページを先方へ渡さずに遅れて読む", () => {
    expect(render("![円](https://i.gyazo.com/a.png)")).toContain(
      '<img src="https://i.gyazo.com/a.png" alt="円" loading="lazy" decoding="async" referrerpolicy="no-referrer">'
    );
  });

  it("http の画像はリンクにとどめる (読み込まない)", () => {
    const html = render("![円](http://example.com/a.png)");
    expect(html).not.toContain("<img");
    expect(html).toContain(
      `<a href="http://example.com/a.png" rel="${LINK_REL}">円</a>`
    );
  });

  it("javascript: の画像は何も読まない", () => {
    const html = render("![x](javascript:alert(1))");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<a ");
  });

  it.each([
    "https://i.gyazo.com/a.mp4",
    "https://i.gyazo.com/a.WEBM",
    "https://example.com/a.mp4?raw=1#t=2",
  ])("%s は音なし・ループの動画で、自動再生は付けない", (src) => {
    const html = render(`![動き](${src})`);
    expect(html).toContain("<video ");
    expect(html).toContain("muted loop playsinline");
    expect(html).toContain("data-md-video");
    expect(html).toContain('aria-label="動き"');
    expect(html).not.toContain("autoplay");
  });

  it("拡張子が途中にあるだけなら画像のまま", () => {
    expect(render("![x](https://example.com/a.mp4.png)")).toContain("<img ");
  });
});

describe("埋め込み (YouTube / Vimeo)", () => {
  const youtube = "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ";

  it.each([
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://youtube.com/watch?v=dQw4w9WgXcQ&t=10s",
    "https://m.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://youtu.be/dQw4w9WgXcQ?si=abc",
    "https://www.youtube.com/shorts/dQw4w9WgXcQ",
    "https://www.youtube.com/embed/dQw4w9WgXcQ",
    "<https://youtu.be/dQw4w9WgXcQ>",
    "[https://youtu.be/dQw4w9WgXcQ](https://youtu.be/dQw4w9WgXcQ)",
  ])("%s だけの行は、組み直した再生器にする", (line) => {
    const html = render(line);
    expect(html).toContain(`<iframe src="${youtube}"`);
    expect(html).toContain(
      'sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"'
    );
    expect(html).toContain('loading="lazy"');
    expect(html).not.toContain("<p>");
  });

  it("Vimeo は数字の ID だけを組み直す", () => {
    expect(render("https://vimeo.com/123456789")).toContain(
      '<iframe src="https://player.vimeo.com/video/123456789?dnt=1"'
    );
  });

  it.each([
    ["文中の URL", "これを見て https://youtu.be/dQw4w9WgXcQ"],
    ["よく似たホスト", "https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ"],
    ["名指ししていないホスト", "https://evil.example/embed/dQw4w9WgXcQ"],
    ["末尾だけ同じホスト", "https://notyoutu.be/dQw4w9WgXcQ"],
    ["Vimeo の末尾だけ同じホスト", "https://evilvimeo.com/123456"],
    ["形の違う ID", "https://youtu.be/dQw4w9WgXc%22"],
    ["短い ID", "https://www.youtube.com/watch?v=abc"],
    ["数字でない Vimeo", "https://vimeo.com/channels/staffpicks"],
    ["文字が URL でないリンク", "[動画](https://youtu.be/dQw4w9WgXcQ)"],
    ["2 行目がある段落", "https://youtu.be/dQw4w9WgXcQ\n続き"],
  ])("%s は埋め込まない", (_label, line) => {
    expect(render(line)).not.toContain("<iframe");
  });

  it("embedOf は書かれた URL の残りを持ち込まない", () => {
    expect(
      embedOf("https://www.youtube.com/watch?v=dQw4w9WgXcQ&autoplay=1#x")
    ).toEqual({ src: youtube, title: "YouTube の動画" });
    expect(embedOf("https://user:pass@youtu.be/dQw4w9WgXcQ")).toBeNull();
    expect(embedOf("ftp://youtu.be/dQw4w9WgXcQ")).toBeNull();
    expect(embedOf("not a url")).toBeNull();
  });
});

describe("文書の形", () => {
  it("見出しはページの階層の下に入れ、h6 で止める", () => {
    expect(render("# a\n## b", 3)).toBe("<h3>a</h3>\n<h4>b</h4>\n");
    expect(render("# a\n#### b", 4)).toBe("<h4>a</h4>\n<h6>b</h6>\n");
  });

  it("改行は改行のまま (プレーンテキストだった頃と同じ見た目)", () => {
    expect(render("1 行目\n2 行目")).toBe("<p>1 行目<br>\n2 行目</p>\n");
  });

  it("空の説明は何も描かない", () => {
    expect(render("")).toBe("");
    expect(render("  \n ")).toBe("");
  });
});
