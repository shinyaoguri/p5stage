import { localePath, type PageLocale } from "../i18n/locale";
import { isGitHubLogin, sketchPath } from "../sketches/content";
import { isSketchId } from "../sketches/id";
import { LICENSE_SHORT_NAME, LICENSE_URL } from "../sketches/license";
import type { PublicSketchSummary } from "../sketches/store";

/**
 * HTML と Markdown の優先度を比べ、同率なら明示された Markdown を選ぶ。
 * ワイルドカードだけでは Markdown にしない。引用符内の区切りは値の一部。
 */
function prefersMarkdown(accept: string): boolean {
  let markdown = 0;
  let html: number | undefined;
  let text: number | undefined;
  let any: number | undefined;
  const ranges = accept.toLowerCase().replace(/"(?:[^"\\]|\\.)*"/g, '""');
  for (const range of ranges.split(",")) {
    const [type, ...params] = range.split(";").map((part) => part.trim());
    const weight = params.find((part) => /^q\s*=/.test(part));
    const value = weight?.slice(weight.indexOf("=") + 1).trim() ?? "1";
    const q = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(value)
      ? Number(value)
      : 0;
    if (type === "text/markdown") markdown = Math.max(markdown, q);
    if (type === "text/html") html = Math.max(html ?? 0, q);
    if (type === "text/*") text = Math.max(text ?? 0, q);
    if (type === "*/*") any = Math.max(any ?? 0, q);
  }
  return markdown > 0 && markdown >= (html ?? text ?? any ?? 0);
}

/** 案内に書く機能のうち、環境によって出していないことがあるもの (#1168)。 */
export interface GuideFeatures {
  readonly live: boolean;
  readonly studios: boolean;
}

/** エージェント向けの案内。リンクも、読んだ言語の画面を指す。 */
export function siteGuide(
  { locale, base }: PageLocale,
  { live, studios }: GuideFeatures
): string {
  const editor = `https://p5stage.org${localePath(base, "/edit")}`;
  return locale === "en"
    ? `# p5stage

p5stage is a place to write, run and share p5.js sketches in the browser.
A sketch's page shows it running next to its code${live ? ", its past revisions and live coding" : " and its past revisions"}.
${studios ? "In studios, people in a class or workshop bring their sketches together.\n" : ""}
## Usage

- Start in the [editor](${editor}) without logging in.
- Log in with GitHub to save sketches to your own Gists.
- Viewing public sketches doesn't require logging in.
- Add /ja before the path for the Japanese page.

## For agents

Request a sketch URL the user gave you with Accept: text/markdown.
It returns the title, author, description and license of a publicly listed sketch.
Please don't crawl listings or bulk-download code or past revisions.
`
    : `# p5stage

p5stage は、ブラウザで p5.js のスケッチを書き、動かし、共有できるサービスです。
作品ページでは実行結果とコードを見比べ、過去の版${live ? "やライブ制作の様子" : ""}を見られます。
${studios ? "スタジオでは授業やワークショップの参加者が作品を持ち寄れます。\n" : ""}
## 使い方

- [エディタ](${editor})でログインせずに制作を始められます。
- GitHub でログインすると、作品を自分の Gist に保存できます。
- 公開作品の閲覧にログインは要りません。

## エージェントによる参照

利用者が指定した作品の URL に Accept: text/markdown を付けてください。
公開一覧に載る作品の題、作者、説明、ライセンスを返します。
一覧の巡回、コードや過去の版の一括取得は控えてください。
`;
}

const CACHE_SECONDS = 60;
export const MARKDOWN_RATE_PERIOD = 60;

interface SummarySources {
  readonly cache: Pick<Cache, "match" | "put">;
  readonly limiter: {
    limit(options: { key: string }): Promise<{ success: boolean }>;
  };
  readonly load: (id: string) => Promise<PublicSketchSummary | null>;
  /** サイトの案内に書く機能。 */
  readonly guide: GuideFeatures;
}

/** 投稿の見出しやリンク記法が案内の一部にならないよう、1 行のテキストにする。 */
function plain(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\\*_`[\]<>#]/g, "\\$&");
}

function renderSummary(
  summary: PublicSketchSummary,
  { locale }: PageLocale
): string {
  const [author, license] =
    locale === "en" ? ["By", "License"] : ["作者", "ライセンス"];
  return (
    [
      "# " + plain(summary.title),
      `${author} @${summary.login}`,
      plain(summary.description),
      `${license} [${LICENSE_SHORT_NAME}](${LICENSE_URL})`,
    ]
      .filter(Boolean)
      .join("\n\n") + "\n"
  );
}

function unavailable(status: number): Response {
  const headers = new Headers({ "Cache-Control": "no-store", Vary: "Accept" });
  if (status === 429 || status === 503)
    headers.set("Retry-After", String(MARKDOWN_RATE_PERIOD));
  // null の 404 は Astro がエラーページに回し、同じ作品をもう一度照会する。
  return new Response(status === 404 ? "Not Found\n" : null, {
    status,
    headers,
  });
}

function markdown(
  request: Request,
  body: string,
  cacheControl: string
): Response {
  return new Response(request.method === "HEAD" ? null : body, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": cacheControl,
      Vary: "Accept",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}

/** ID だけを鍵にし、古い作者名・恒久リンク・追跡用のクエリも 1 件にまとめる。 */
async function readSummary(
  url: URL,
  id: string,
  sources: SummarySources
): Promise<PublicSketchSummary | Response> {
  const key = new Request(new URL("/__markdown/v1/" + id, url.origin));
  try {
    const hit = await sources.cache.match(key);
    if (hit) return await hit.json<PublicSketchSummary>();
  } catch {
    // キャッシュが不調でも D1 の上限は必ず通す。
  }

  try {
    const { success } = await sources.limiter.limit({ key: "public-sketch" });
    if (!success) return unavailable(429);
  } catch {
    return unavailable(503);
  }

  const summary = await sources.load(id);
  if (!summary) return unavailable(404);
  try {
    await sources.cache.put(
      key,
      Response.json(summary, {
        headers: { "Cache-Control": "max-age=" + CACHE_SECONDS },
      })
    );
  } catch {
    // 保存できなければ今回の結果だけを返す。
  }
  return summary;
}

/** Markdown は HTML 描画の前に完結させ、対象外でも重い処理へ戻さない (#786)。 */
export async function negotiatePage(
  request: Request,
  url: URL,
  page: PageLocale,
  next: () => Promise<Response>,
  sources: SummarySources
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return next();
  if (!prefersMarkdown(request.headers.get("Accept") ?? "")) {
    const response = await next();
    const headers = new Headers(response.headers);
    const vary = headers
      .get("Vary")
      ?.toLowerCase()
      .split(/\s*,\s*/);
    if (!vary?.includes("accept") && !vary?.includes("*"))
      headers.append("Vary", "Accept");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }

  if (url.pathname === "/")
    return markdown(
      request,
      siteGuide(page, sources.guide),
      "public, max-age=3600"
    );
  if (url.searchParams.has("rev")) return unavailable(406);

  const match = /^\/(?:@([^/]+)|s)\/([^/]+)\/?$/.exec(url.pathname);
  if (!match) return unavailable(406);
  const [, login, id] = match;
  if (!id || !isSketchId(id) || (login !== undefined && !isGitHubLogin(login)))
    return unavailable(404);
  const summary = await readSummary(url, id, sources);
  if (summary instanceof Response) return summary;
  if (login !== summary.login) {
    return new Response(null, {
      status: 302,
      headers: {
        Location: sketchPath(summary.login, id),
        "Cache-Control": "no-store",
        Vary: "Accept",
      },
    });
  }
  return markdown(request, renderSummary(summary, page), "no-store");
}
