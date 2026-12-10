/**
 * 実行 iframe を配信するオリジンのセキュリティヘッダ。
 *
 * このオリジンは他者のコードをそのまま実行する場所なので、本体サイトから隔離する
 * (docs/requirements.md 5.1)。本体と違い iframe への埋め込みが前提なので
 * `X-Frame-Options: DENY` は使えず、`frame-ancestors` で埋め込み元を絞る。
 */
export function buildSecurityHeaders(webOrigin: string): Headers {
  const headers = new Headers();
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  // 埋め込めるのは本体サイトだけ。他サイトからの hotlink 的な利用を防ぐ。
  headers.set("Content-Security-Policy", `frame-ancestors ${webOrigin}`);
  // 本体と同じサイト (p5stage.org) の別オリジンなので、ブラウザは既定で本体と同じ
  // エージェントクラスタ (= 同じイベントループ) に置きうる。作品の無限ループで本体の
  // 画面まで固まらないよう、オリジン単位のクラスタを求める (#527 / ADR 0081 の影響)。
  // デスクトップの Chrome ではこれでプロセスが分かれる (試作: scripts/spikes/cast-isolation/)。
  // サイト分離の無い環境 (メモリの少ない Android など) と WebKit では固まるまま。
  // ランナーと作品 (srcdoc) は同じオリジンのままなので、互いに触れる仕組み (ADR 0007) は変わらない。
  headers.set("Origin-Agent-Cluster", "?1");
  return headers;
}

/** 既存レスポンスのヘッダにセキュリティヘッダを重ねる。 */
export function withSecurityHeaders(
  response: Response,
  webOrigin: string
): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of buildSecurityHeaders(webOrigin)) {
    headers.set(name, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
