/**
 * 作品ページの Gist へのリンク (#445)。**作者にだけ見せる。**
 *
 * Gist は作者が持つ記録の置き場で、閲覧者への入口ではない。HTML は共有キャッシュに
 * 載って全員に配られるので、Gist の場所は書かない。HTML にあるのは `href` の無い
 * 隠れたリンクだけで、作者だと分かったときに `no-store` の API の応答
 * (`sketch-actions.ts` が引く) からここが埋める。
 */

/** API の応答から Gist のページの URL を読む。無ければ null。 */
export function readGistUrl(body: unknown): string | null {
  const url = (body as { gistUrl?: unknown } | null)?.gistUrl;
  return typeof url === "string" && url.startsWith("https://gist.github.com/")
    ? url
    : null;
}

/**
 * リンクの行き先。過去の版を見ているなら、GitHub 側もその版を指す (Gist は
 * `<id>/<sha>` で開ける)。見ている版は URL の `?rev=` にある (ADR 0062)。
 */
export function gistHrefFor(base: string, pageUrl: string): string {
  const revision = new URL(pageUrl).searchParams.get("rev");
  return revision === null || revision === "" ? base : `${base}/${revision}`;
}

/** Gist のリンクを出す。`body` は作者への API の応答。場所が読めなければ隠れたまま。 */
export function showGistLink(link: HTMLAnchorElement, body: unknown): void {
  const base = readGistUrl(body);
  if (base === null) return;

  // 版を行き来したときは `sketch-view.ts` がこの値に `/<sha>` を足し直す (#399)。
  link.dataset.gistBase = base;
  link.href = gistHrefFor(base, location.href);
  link.hidden = false;
}
