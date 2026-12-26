/**
 * `/ja/` のページの応答を、同じ言語の中で行き来できる形にする (#1310 / ADR 0971)。
 *
 * ページと部品はパスに言語を付けずに書く。1 か所ずつ付けると、付け忘れたリンクだけが英語へ
 * 移ってしまうので、出ていく応答でまとめて付ける。`hreflang` のあるリンクは、言語を替えるためのもの
 * なので触らない。
 */

import { localePath } from "./locale";

/** 転送先に言語を付ける。同じオリジンの絶対 URL でも、パスだけでもよい。 */
export function localizeLocation(
  location: string,
  base: string,
  origin: string
): string {
  if (location.startsWith(`${origin}/`))
    return origin + localePath(base, location.slice(origin.length));
  return localePath(base, location);
}

export function localizeResponse(
  response: Response,
  base: string,
  origin: string
): Response {
  if (base === "") return response;
  const location = response.headers.get("Location");
  if (location !== null) {
    const headers = new Headers(response.headers);
    headers.set("Location", localizeLocation(location, base, origin));
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
  if (!response.headers.get("Content-Type")?.startsWith("text/html"))
    return response;
  const rewrite = (attribute: string) => ({
    element(element: Element) {
      const path = element.getAttribute(attribute);
      if (path !== null)
        element.setAttribute(attribute, localePath(base, path));
    },
  });
  return new HTMLRewriter()
    .on("a[href]:not([hreflang])", rewrite("href"))
    .on("form[action]", rewrite("action"))
    .transform(response);
}
