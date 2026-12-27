/**
 * スタジオとコレクションの説明 (#274 / ADR 0056) と、スケッチの解説 (#1403) を Markdown から
 * HTML にする。
 *
 * **生の HTML は許さない** (`html: false`)。書かれた `<script>` は文字のまま出る。
 * 出る要素は記法から生まれるものと、ここで描く画像・動画・埋め込みだけなので、
 * 後段のサニタイザは置かない (ADR 0024 の dompurify はブラウザ専用で、ここでは使わない)。
 * ページではサーバ (Workers) で描くので、JS が無くても読める。エディタの下見は同じ関数を
 * ブラウザで使う。
 *
 * 守ること:
 *
 * - リンクは `http:` / `https:` / `mailto:` だけ。それ以外 (`javascript:`・`data:`・
 *   相対 URL) はリンクにせず文字のまま残す。リンクには `rel="nofollow ugc noopener noreferrer"`
 * - 画像は https なら出どころを問わない。どのページから読まれたかを渡さない
 *   (`referrerpolicy="no-referrer"`)。http の画像はリンクとして出す
 * - 画像の記法で拡張子が `mp4` / `webm` なら `<video>`。自動再生はスクリプトが受け持ち、
 *   動きを減らす設定では再生しない (`scripts/ui/card-motion.ts`)
 * - YouTube / Vimeo の URL だけを書いた行は埋め込みのプレイヤーにする。書かれた URL を
 *   そのまま `src` に入れず、名指ししたホストと形から動画 ID を取り出して組み直す
 */

import markdownIt, {
  type MarkdownIt,
  type RendererRule,
  type Token,
} from "markdown-it";

import { highlightCode } from "./highlight";

/** リンクにしてよい URL の形。`normalizeLink` を通った後の値に当てる。 */
const SAFE_LINK = /^(?:https?:|mailto:)/i;

/** リンクに付ける rel。書き手の投稿 (ugc) で、行き先へ何も渡さない。 */
export const LINK_REL = "nofollow ugc noopener noreferrer";

/** 埋め込みの iframe に許すこと。再生器が動き、全画面と別窓 (「YouTube で見る」) が開ける。 */
const EMBED_SANDBOX =
  "allow-scripts allow-same-origin allow-presentation allow-popups";
const EMBED_ALLOW = "fullscreen; picture-in-picture; encrypted-media";

/** 埋め込める動画の在りか。 */
export interface Embed {
  readonly src: string;
  readonly title: string;
}

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const VIMEO_ID = /^[0-9]{1,12}$/;
const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
]);
const VIMEO_HOSTS = new Set(["vimeo.com", "www.vimeo.com"]);

/**
 * URL が埋め込める動画を指すなら、組み直した再生器の在りかを返す。
 *
 * ホストは URL を解いて完全一致で比べる (`youtube.com.example` は通さない)。ID も形を
 * 確かめてから組み直すので、書かれた URL の残り (クエリ・断片) は再生器に届かない。
 */
export function embedOf(href: string): Embed | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username !== "" || url.password !== "") return null;
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split("/").filter((part) => part !== "");

  let youtube: string | null = null;
  if (host === "youtu.be" && segments.length === 1) {
    youtube = segments[0] ?? null;
  } else if (YOUTUBE_HOSTS.has(host)) {
    if (url.pathname === "/watch") youtube = url.searchParams.get("v");
    else if (
      segments.length === 2 &&
      (segments[0] === "shorts" || segments[0] === "embed")
    ) {
      youtube = segments[1] ?? null;
    }
  }
  if (youtube !== null && YOUTUBE_ID.test(youtube)) {
    return {
      src: `https://www.youtube-nocookie.com/embed/${youtube}`,
      title: "YouTube",
    };
  }

  if (VIMEO_HOSTS.has(host) && segments.length === 1) {
    const id = segments[0] ?? "";
    if (VIMEO_ID.test(id)) {
      return {
        src: `https://player.vimeo.com/video/${id}?dnt=1`,
        title: "Vimeo",
      };
    }
  }
  return null;
}

/** 画像の記法で書いた URL が動画か (拡張子で見る。クエリと断片は除く)。 */
function isVideo(src: URL): boolean {
  return /\.(?:mp4|webm)$/i.test(src.pathname);
}

/** トークンの属性を文字で読む (markdown-it 15 は数も返しうる型にしている)。 */
function attrOf(token: Token | undefined, name: string): string | null {
  const value = token?.attrGet(name);
  return value === undefined || value === null ? null : String(value);
}

/** 描くときに渡す値。 */
type RenderEnv = {
  /** 本文の中の `#` をどの段の見出しにするか (ページの見出しの階層の下に入れる)。 */
  readonly headingBase: number;
};

function createRenderer(): MarkdownIt {
  const md: MarkdownIt = markdownIt({
    html: false,
    // 書かれた URL もリンクにする (validateLink は linkify にも効く)。
    linkify: true,
    // 改行をそのまま改行にする。プレーンテキストだった頃の説明が同じ見た目で移る。
    breaks: true,
    typographer: false,
    // `js` と書いたコード例に色を付ける。空文字を返した言語は、既定どおり文字のまま出る。
    highlight: (code, language) =>
      highlightCode(code, language, md.utils.escapeHtml),
  });
  const escape = md.utils.escapeHtml;

  md.validateLink = (url) => SAFE_LINK.test(url.trim());

  // 見出しの段を下げる。h6 で止める。
  md.core.ruler.push("heading_base", (state) => {
    const base = (state.env as Partial<RenderEnv>).headingBase ?? 1;
    for (const token of state.tokens) {
      if (token.type !== "heading_open" && token.type !== "heading_close") {
        continue;
      }
      const level = Number(token.tag.slice(1));
      token.tag = `h${Math.min(6, level + base - 1)}`;
    }
  });

  // 段落の中身が URL そのもののリンク 1 つだけなら、埋め込みに置き換える。
  md.core.ruler.push("embed", (state) => {
    const tokens = state.tokens;
    for (let index = 0; index + 2 < tokens.length; index += 1) {
      const open = tokens[index];
      const inline = tokens[index + 1];
      const close = tokens[index + 2];
      if (
        open?.type !== "paragraph_open" ||
        inline?.type !== "inline" ||
        close?.type !== "paragraph_close"
      ) {
        continue;
      }
      const embed = embedOfLine(inline.children ?? []);
      if (embed === null) continue;
      const token = new state.Token("embed", "", 0);
      token.meta = { src: embed.src, title: embed.title };
      token.block = true;
      tokens.splice(index, 3, token);
    }
  });

  md.renderer.rules.embed = (tokens, index) => {
    const meta = tokens[index]?.meta;
    const embed: Embed = {
      src: String(meta?.src ?? ""),
      title: String(meta?.title ?? ""),
    };
    return (
      `<div class="md-embed"><iframe src="${escape(embed.src)}" title="${escape(embed.title)}"` +
      ` loading="lazy" sandbox="${EMBED_SANDBOX}" allow="${EMBED_ALLOW}" allowfullscreen` +
      // YouTube の埋め込みは Referer が無いと再生を断る。オリジンだけを渡す。
      ` referrerpolicy="strict-origin-when-cross-origin"></iframe></div>\n`
    );
  };

  const renderLinkOpen: RendererRule = (tokens, index, options, _env, self) => {
    tokens[index]?.attrSet("rel", LINK_REL);
    return self.renderToken(tokens, index, options);
  };
  md.renderer.rules.link_open = renderLinkOpen;

  md.renderer.rules.image = (tokens, index, options, env, self) => {
    const token = tokens[index];
    if (token === undefined) return "";
    const src = attrOf(token, "src") ?? "";
    const alt = self.renderInlineAsText(token.children ?? [], options, env);
    const url = URL.canParse(src) ? new URL(src) : null;
    if (url === null || url.protocol !== "https:") {
      // https でない画像 (http・mailto) はリンクにとどめる。読み込みを起こさない。
      const label = alt === "" ? src : alt;
      return url === null
        ? escape(label)
        : `<a href="${escape(src)}" rel="${LINK_REL}">${escape(label)}</a>`;
    }
    if (isVideo(url)) {
      const label = alt === "" ? "" : ` aria-label="${escape(alt)}"`;
      return (
        `<video src="${escape(src)}"${label} controls muted loop playsinline` +
        ` preload="metadata" data-md-video></video>`
      );
    }
    const title = attrOf(token, "title");
    return (
      `<img src="${escape(src)}" alt="${escape(alt)}"` +
      (title === null ? "" : ` title="${escape(title)}"`) +
      ` loading="lazy" decoding="async" referrerpolicy="no-referrer">`
    );
  };

  return md;
}

/**
 * 段落の中身から、埋め込める行かを読む。リンク 1 つだけで、見えている文字が URL そのもの
 * (書いた URL が自動でリンクになったもの・`<URL>`・文字と行き先が同じリンク) のときだけ。
 */
function embedOfLine(children: readonly Token[]): Embed | null {
  if (children.length !== 3) return null;
  const [open, text, close] = children;
  if (
    open?.type !== "link_open" ||
    text?.type !== "text" ||
    close?.type !== "link_close"
  ) {
    return null;
  }
  const href = attrOf(open, "href") ?? "";
  const bare =
    open.markup === "linkify" ||
    open.markup === "autolink" ||
    text.content === href;
  return bare ? embedOf(href) : null;
}

let renderer: MarkdownIt | null = null;

/**
 * 本文を HTML にする。`headingBase` は本文の中の `#` を何段の見出しにするか。
 * 空の本文は空文字を返す。
 */
export function renderMarkdown(
  text: string,
  options: { readonly headingBase: number }
): string {
  if (text.trim() === "") return "";
  renderer ??= createRenderer();
  const env: RenderEnv = { headingBase: options.headingBase };
  return renderer.render(text, env);
}
