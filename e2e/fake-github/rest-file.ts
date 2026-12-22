/**
 * Gist の REST が返す 1 ファイルの形 (#1187)。偽 GitHub (`server.ts`) と単体テストの偽 Gist
 * (`apps/web/test/helpers/fake-gist.ts`) が共用する。
 *
 * 本物の公開 Gist を読んで確かめた返し方 (調べた件数と表は #1187 のコメント):
 *
 * - UTF-8 でない中身 (画像など) は `encoding: "base64"` で、`content` は base64 の文字列。
 *   **`truncated` は false のまま**
 * - UTF-8 の中身は `encoding: "utf-8"`。ただし制御文字は `^[` のような書き方に変わり、
 *   `\u001b` と文字で書いてあるだけの所も `\^[` に変わる
 * - `Accept: application/vnd.github.base64+json` を付けると、どのファイルも元のバイト列の
 *   base64 で返る
 */

import { createHash } from "node:crypto";

/** 中身を base64 で受け取る media type。 */
const BASE64_MEDIA_TYPE = "application/vnd.github.base64+json";

/** REST が 1 ファイルで返す上限 (バイト)。 */
const MAX_CONTENT_BYTES = 1024 * 1024;

export interface RestFile {
  readonly size: number;
  readonly truncated: boolean;
  readonly encoding: "utf-8" | "base64";
  readonly content: string;
  readonly raw_url: string;
}

/** その要求が、中身を base64 で求めているか。 */
export function wantsBase64(accept: string | null | undefined): boolean {
  return (accept ?? "").includes(BASE64_MEDIA_TYPE);
}

/** Git の blob の SHA (`blob <バイト数>\0<中身>` の SHA-1)。 */
export function blobSha(bytes: Uint8Array): string {
  return createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
}

/** UTF-8 として正しければその文字列、正しくなければ null。 */
export function utf8OrNull(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes
    );
  } catch {
    return null;
  }
}

/** 本物と同じく 60 文字ごとに改行を入れた base64。 */
function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString("base64")
    .replace(/.{1,60}/g, "$&\n");
}

/**
 * 制御文字の書き換え。`\u001b` と文字で書いてある所も `\^[` になる。タブ・改行・`\v`・`\f`・
 * `\b` は変わらない。
 */
function caret(text: string): string {
  const letter = (code: number) => `^${String.fromCharCode(code + 0x40)}`;
  return (
    text
      .replace(
        /\\u00(0[0-7ef]|1[0-9a-f])/g,
        (_, hex: string) => `\\${letter(Number.parseInt(hex, 16))}`
      )
      // eslint-disable-next-line no-control-regex -- 書き換えの対象そのもの
      .replace(/[\x00-\x07\x0e-\x1f]/g, (char) => letter(char.charCodeAt(0)))
  );
}

/** 1 ファイルの応答。1MB を超える分は切り詰める。 */
export function restFile(
  bytes: Uint8Array,
  rawUrl: string,
  options: { readonly base64: boolean }
): RestFile {
  const head = bytes.subarray(0, MAX_CONTENT_BYTES);
  const text = options.base64 ? null : utf8OrNull(head);
  return {
    size: bytes.length,
    truncated: bytes.length > MAX_CONTENT_BYTES,
    encoding: text === null ? "base64" : "utf-8",
    content: text === null ? base64(head) : caret(text),
    raw_url: rawUrl,
  };
}
