/**
 * 作品ページの Gist へのリンク (#445)。**作者にだけ見せる。**
 *
 * Gist は作者が持つ記録の置き場で、閲覧者への入口ではない。HTML は共有キャッシュに
 * 載って全員に配られるので、Gist の場所は書かない。HTML にあるのは `href` の無い
 * 隠れたリンクだけで、作者だと分かったときにここが `no-store` の API から引いて埋める
 * (閲覧数 — `view-count.ts` — と同じ形)。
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

/** Gist の場所を引いてリンクに出す。引けなければ隠れたまま。 */
export async function showGistLink(
  link: HTMLAnchorElement,
  sketchId: string
): Promise<void> {
  let base: string | null = null;
  try {
    const response = await fetch(
      `/api/sketches/${encodeURIComponent(sketchId)}`,
      {
        headers: { Accept: "application/json" },
      }
    );
    if (response.ok) base = readGistUrl(await response.json());
  } catch {
    // 通信できないだけで閲覧を壊さない。リンクが出ないだけ。
  }
  if (base === null) return;

  // 版を行き来したときは `sketch-view.ts` がこの値に `/<sha>` を足し直す (#399)。
  link.dataset.gistBase = base;
  link.href = gistHrefFor(base, location.href);
  link.hidden = false;
}
