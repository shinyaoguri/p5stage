/**
 * 同期チャネルへの接続を、繋いだ直後に理由を付けて閉じる。
 *
 * **ブラウザからは upgrade のステータスが読めない** (ADR 0017 の決定 5) ので、4xx で断ると
 * 画面は「繋げない作品」と「障害」を区別できず、繋ぎ直しを投げ続ける。close code なら読めて、
 * そこで止まれる。Durable Object は起こさない。
 */
export function refuse(code: number, reason: string): Response {
  const pair = new WebSocketPair();
  const client = pair[0];
  const server = pair[1];
  server.accept();
  server.close(code, reason);
  return new Response(null, { status: 101, webSocket: client });
}
