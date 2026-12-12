import { pageMarkdown } from "./page-markdown";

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

/** 公開ページが描画を終えてから配り分ける。通常の HTML はストリームのまま渡す。 */
export async function negotiatePage(
  request: Request,
  response: Response
): Promise<Response> {
  if (
    (request.method !== "GET" && request.method !== "HEAD") ||
    response.status !== 200 ||
    !/^text\/html(?:\s*;|$)/i.test(response.headers.get("Content-Type") ?? "")
  )
    return response;

  const headers = new Headers(response.headers);
  const vary = headers
    .get("Vary")
    ?.toLowerCase()
    .split(/\s*,\s*/);
  if (!vary?.includes("accept") && !vary?.includes("*"))
    headers.append("Vary", "Accept");

  if (!prefersMarkdown(request.headers.get("Accept") ?? "")) {
    return new Response(response.body, { headers });
  }

  headers.set("Content-Type", "text/markdown; charset=utf-8");
  for (const key of [
    "Content-Length",
    "Content-Encoding",
    "Content-Range",
    "Transfer-Encoding",
    "ETag",
    "Last-Modified",
  ]) {
    headers.delete(key);
  }
  const body =
    request.method === "HEAD" ? null : pageMarkdown(await response.text());
  return new Response(body, { headers });
}
