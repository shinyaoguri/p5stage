/**
 * 「Gist が GitHub 側で消えた」を確定する (ADR 0026)。
 *
 * 消えたと確定した作品は**凍結され、二度と戻らない** (編集も続きの保存もできなくなる)。
 * 取り消せない判断なので、404 を 1 回見ただけでは決めない。直後にもう一度取りに行き、
 * そこでも 404 なら確定する。一時的な 404 (GitHub 側の揺れ) で作品を凍らせないため。
 *
 * 2 回目が 404 以外で失敗した (レート制限・障害) なら**確定しない**。何が起きているか
 * 分からない間は、凍結より「今は保存できない」の方が取り返しが付く。
 */

import { GistError } from "./gist";

/** 404 を受けた後に呼ぶ。もう一度取りに行って、それも 404 なら true。 */
export async function confirmGistGone(
  recheck: () => Promise<unknown>
): Promise<boolean> {
  try {
    await recheck();
    return false;
  } catch (error) {
    return error instanceof GistError && error.kind === "not_found";
  }
}

/** 投げられたものが「Gist が無い」(404) か。 */
export function isGistNotFound(error: unknown): boolean {
  return error instanceof GistError && error.kind === "not_found";
}
