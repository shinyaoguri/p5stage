/**
 * 実行 iframe を配信するオリジンのセキュリティヘッダ。
 *
 * このオリジンは他者のコードをそのまま実行する場所なので、本体サイトから隔離する
 * (docs/requirements.md 5.1)。本体と違い iframe への埋め込みが前提なので
 * `X-Frame-Options: DENY` は使えず、`frame-ancestors` で埋め込み元を絞る。
 *
 * 埋め込み元 (`parentOrigin`) はふつう本体で、cast の使い捨ての実行オリジンでは cast の
 * 画面 (#673 — `served-origin.ts` の `embedderFor` が決める)。
 */
export function buildSecurityHeaders(parentOrigin: string): Headers {
  const headers = new Headers();
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  // 埋め込めるのは親 1 つだけ。他サイトからの hotlink 的な利用を防ぐ。
  headers.set("Content-Security-Policy", `frame-ancestors ${parentOrigin}`);
  // 本体と preview は同じサイトなので、そのままでは Chrome が同じプロセス・同じイベント
  // ループに載せ、作品の `while (true) {}` で本体の画面まで固まる。明示して別のエージェント
  // クラスタを求めると、Chrome はプロセスも分ける (#520・#527)。WebKit では効かない。
  // ランナーと作品 (`srcdoc`) は同じオリジンのままなので、両者の同一オリジンの仕組み
  // (ADR 0007) は崩れない。閲覧コンテキストグループの中で最初に読み込んだ文書の値に固定
  // されるため、文書だけでなくすべての応答に同じ値を付ける。
  headers.set("Origin-Agent-Cluster", "?1");
  return headers;
}

/** 既存レスポンスのヘッダにセキュリティヘッダを重ねる。 */
export function withSecurityHeaders(
  response: Response,
  parentOrigin: string
): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of buildSecurityHeaders(parentOrigin)) {
    headers.set(name, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
