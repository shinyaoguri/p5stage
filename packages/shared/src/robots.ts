/**
 * `/robots.txt` の中身 (#680 / ADR 0107)。
 *
 * 本体は AI の学習用クローラだけを断り、検索用は通す。実行オリジン (`preview`・`s-<鍵>`) と
 * アセット配信 (`assets`) は検索に載せる理由も無いので、すべてのクローラを断る。
 *
 * どちらも守るかどうかはクローラ次第で、強制力は無い。作品のライセンス (ADR 0098) とも
 * 別の話で、断るのはサイトからの収集であって利用の条件を変えるものではない。
 */

/** robots.txt を配る道筋。 */
export const ROBOTS_PATH = "/robots.txt";

/**
 * 本体で断る AI の学習用クローラの User-agent (製品トークン)。
 *
 * **学習に使うと名乗っているもの**だけを載せる。同じ会社でも検索や利用者の依頼で取りに来る
 * もの (OAI-SearchBot・ChatGPT-User・Claude-SearchBot・Claude-User など) は検索用として通す。
 * 新しい学習用クローラが名乗りを公開したら、ここへ足す。
 */
export const AI_TRAINING_CRAWLERS = [
  // OpenAI
  "GPTBot",
  // Anthropic (anthropic-ai は以前の名乗り)
  "ClaudeBot",
  "anthropic-ai",
  // Google の Gemini などの学習 (検索の Googlebot とは別の製品トークン)
  "Google-Extended",
  // Apple の生成 AI の学習 (検索の Applebot とは別の製品トークン)
  "Applebot-Extended",
  // Common Crawl (多くのモデルの学習データの元)
  "CCBot",
  // ByteDance
  "Bytespider",
  // Meta
  "meta-externalagent",
  // Cohere
  "cohere-training-data-crawler",
  // Allen Institute for AI
  "Ai2Bot",
] as const;

/** 本体の robots.txt。学習用クローラは全体を断り、ほかは通す。 */
export function siteRobotsTxt(): string {
  return [
    ...AI_TRAINING_CRAWLERS.map((agent) => `User-agent: ${agent}`),
    "Disallow: /",
    "",
    "User-agent: *",
    "Allow: /",
    "",
  ].join("\n");
}

/** 実行オリジンとアセット配信の robots.txt。すべてのクローラを断る。 */
export function closedRobotsTxt(): string {
  return ["User-agent: *", "Disallow: /", ""].join("\n");
}

/** robots.txt の応答。本文は短く変わりにくいので、共有キャッシュに 1 日載せてよい。 */
export function robotsResponse(body: string): Response {
  return new Response(body, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=86400",
    },
  });
}
