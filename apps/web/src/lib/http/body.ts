/**
 * 読まなかった要求の本文を読み捨てる (#38)。
 *
 * **本文付きの要求に、本文を読まないまま応答を返すと `wrangler dev` が落ちる。**
 * 出どころの確認 (403)・ログインの確認 (401)・形式の確認 (415) はどれも本文を見る
 * 前に断るので、この形は API のあちこちで起きる。切る (`cancel`) のでは足りず、
 * **読み切る**必要がある (Phase 3-1 で 415 の直後に落ちたときに分かった)。
 *
 * 3-1 ではアップロードのエンドポイントだけに置いていたが、middleware (ADR 0014) を
 * 通すようにしたところ、同じ形が `POST /api/sketches/adopt` の 401 でも確実に踏まれる
 * ようになった。**弾くエンドポイントごとに覚えて書く**形では次に足すエンドポイントで
 * 必ず忘れるので、要求を 1 本残らず通る場所 (middleware) で最後に読み捨てる。
 */

/**
 * 読み捨てる量の上限。
 *
 * 捨てるために際限なく読む理由は無い。上限を超える分は読まずに切る
 * (そこまで読めば「本文を読まないまま返した」形は解消している)。
 */
const DRAIN_LIMIT_BYTES = 8 * 1024 * 1024;

/**
 * 上限までしか読まない。超えたら null。
 *
 * `arrayBuffer()` で丸ごと読んでから長さを見る形にしないのは、`Content-Length` が
 * 嘘でも上限までしかメモリに載せないため。バイト列を受け取るエンドポイント
 * (アセットの実体 — 3-1 / サムネイル — 4-4) が共通で使う。
 */
export async function readBodyLimited(
  request: Request,
  limit: number
): Promise<Uint8Array<ArrayBuffer> | null> {
  const body = request.body;
  if (body === null) return new Uint8Array(0);

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** 本文を読み切る。既に読まれている・本文が無いなら何もしない。 */
export async function drainRequestBody(request: Request): Promise<void> {
  if (request.bodyUsed || request.body === null) return;

  const reader = request.body.getReader();
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      total += value.byteLength;
      if (total > DRAIN_LIMIT_BYTES) {
        await reader.cancel();
        return;
      }
    }
  } catch {
    // 送り手が先に切っていることがある。捨てるのが目的なので、失敗しても構わない。
  }
}
