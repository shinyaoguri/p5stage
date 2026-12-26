/**
 * 要求の言語を決め、言語を外した URL で Astro に渡す (#1310 / ADR 0971)。
 *
 * 言語は URL だけで決め、`Accept-Language` や Cookie では変えない。Worker の入口で外すので、ページの
 * 照合・転送・404 は、どちらの言語でも同じ経路を通る。決めた言語は要求のヘッダーで渡す。外から
 * 送られてきた同じ名前のヘッダーは信用せず、ここで必ず書き直す。
 */

import {
  hasLocale,
  LOCALE_BASES,
  splitLocale,
  type PageLocale,
} from "./locale";
import { localizeResponse } from "./response";

const LOCALE_HEADER = "X-P5stage-Locale";

/** ミドルウェアが、入口の決めた言語を読む。無ければ、日本語だけを提供している環境。 */
export function requestedLocale(
  request: Request
): PageLocale & { readonly bilingual: boolean } {
  const locale = request.headers.get(LOCALE_HEADER);
  return locale === "en" || locale === "ja"
    ? { locale, base: LOCALE_BASES[locale], bilingual: true }
    : { locale: "ja", base: "", bilingual: false };
}

function withLocale(
  request: Request,
  url: string | URL,
  locale: PageLocale["locale"] | null
): Request {
  const localized = new Request(url, request);
  if (locale === null) localized.headers.delete(LOCALE_HEADER);
  else localized.headers.set(LOCALE_HEADER, locale);
  return localized;
}

export async function serveLocalized(
  request: Request,
  offered: boolean,
  render: (request: Request) => Promise<Response>
): Promise<Response> {
  const url = new URL(request.url);
  const page = offered ? splitLocale(url.pathname) : null;
  // 画面でないもの (API・WebSocket・画像) の要求には手を加えない。`/ja` の下に重ねた画面でない
  // パスもここへ来て、そのままのパスで 404 になる。
  if (page === null || !hasLocale(page.pathname))
    return render(
      request.headers.has(LOCALE_HEADER)
        ? withLocale(request, request.url, null)
        : request
    );
  url.pathname = page.pathname;
  const response = await render(withLocale(request, url, page.locale));
  return localizeResponse(response, page.base, url.origin);
}
