/**
 * 部分応答 (206) の組み立て。配信のエンドポイント (`/a/` のアセット・`/t/` の動く
 * サムネイル) が同じ規則を使う。
 *
 * 範囲の解釈は R2 に任せる (`get` に `range: request.headers` を渡す)。ここは
 * R2 が解釈した範囲を `Content-Range` の形に直すだけ。
 */

/**
 * 部分応答の範囲。R2 が解釈した範囲を、そのまま `Content-Range` の形に直す。
 *
 * 分岐を `"suffix" in range` で書かないのは、**キーはあるが値が undefined** という
 * 形で返ってくるため (`bytes=0-3` に対して `NaN-39/40` を返して気付いた)。
 * 値そのものを見る。
 */
export function contentRange(range: R2Range, size: number): string {
  const suffix = "suffix" in range ? range.suffix : undefined;
  if (typeof suffix === "number") {
    const start = Math.max(size - suffix, 0);
    return `bytes ${start}-${size - 1}/${size}`;
  }

  const offset = ("offset" in range ? range.offset : undefined) ?? 0;
  const length =
    ("length" in range ? range.length : undefined) ?? size - offset;
  return `bytes ${offset}-${offset + length - 1}/${size}`;
}

/**
 * R2 から取った本文を、範囲の要求に合わせて 200 か 206 で返す。
 *
 * `object.range` は要求が無くても入るので、206 にするかどうかは**要求の有無**で決める。
 */
export function bodyResponse(
  request: Request,
  object: R2ObjectBody,
  headers: Headers
): Response {
  if (request.headers.get("Range") === null || object.range === undefined) {
    return new Response(object.body, { status: 200, headers });
  }
  headers.set("Content-Range", contentRange(object.range, object.size));
  return new Response(object.body, { status: 206, headers });
}
