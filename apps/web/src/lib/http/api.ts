/**
 * API ルートで繰り返す作法をまとめる。
 *
 * 「ログインが要るエンドポイント」「状態を変えるエンドポイント」の判定を各ルートで
 * 書き下すと、1 つ書き忘れただけで穴になる。ここを通す形に揃えて、書き忘れを
 * レビューで見つけやすくする。
 */

import { env } from "cloudflare:workers";

import { trustedOrigins } from "../cast/cast-origin";
import { readTermsVersion } from "../legal/config";
import { pendingTermsVersion, termsRequiredBody } from "../legal/gate";
import { hasAcceptedTerms } from "../legal/store";
import { AuthConfigError, currentSession } from "../session/context";
import type { ActiveSession } from "../session/store";

import { readBodyLimited } from "./body";
import { forbiddenResponse, verifyRequestOrigin } from "./origin-guard";

/** エラー応答。本文の形を 1 つに揃える。 */
export function jsonError(
  status: number,
  error: string,
  message?: string
): Response {
  return Response.json(message === undefined ? { error } : { error, message }, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

/**
 * ログイン中のセッションを取り出す。無ければ 401 の応答を返す。
 *
 * 返り値の `session` にはトークンが入る。**応答へそのまま流さないこと** (ADR 0009)。
 */
export async function requireSession(
  request: Request,
  now: number
): Promise<{ session: ActiveSession } | { response: Response }> {
  try {
    const session = await currentSession(request, now);
    if (session === null) {
      return { response: jsonError(401, "unauthorized", "ログインが必要です") };
    }
    return { session };
  } catch (error) {
    if (error instanceof AuthConfigError) {
      return { response: jsonError(500, "misconfigured", error.message) };
    }
    throw error;
  }
}

/**
 * 今の版の利用規約に同意していなければ、403 の応答を返す (#290 / ADR 0045)。
 *
 * **作品を生む・外へ出す書き込み** (作品の作成・保存・派生・Gist の取り込み・スタジオに出す) の
 * エンドポイントでだけ、`requireSession` の直後に呼ぶ。閲覧・実行・いいね・メタデータの変更・
 * 削除は止めない。規約の版が無い (未公開の) 間は D1 を引かずに常に通す。
 *
 * 本文は `{ error: "terms_required", message, version }`。`version` は同意を求めている
 * 今の版で、エディタは同意のダイアログからこれを同意 API へ送り返す。
 */
export async function requireTermsAccepted(
  session: ActiveSession
): Promise<{ ok: true } | { response: Response }> {
  const pending = await pendingTermsVersion(readTermsVersion(), (version) =>
    hasAcceptedTerms(env.DB, session.user.id, version)
  );
  if (pending === null) return { ok: true };
  return {
    response: Response.json(termsRequiredBody(pending), {
      status: 403,
      headers: { "Cache-Control": "no-store" },
    }),
  };
}

/**
 * 状態を変える要求の出どころを確かめる (ADR 0008)。
 *
 * Astro 組み込みの CSRF 保護は `application/json` を素通しするので、JSON で叩く
 * API はここを通らないと守られない。本体のほかに通すのは cast の顔だけ (#673 / ADR 0081
 * 決定 2)。
 */
export function rejectForeignOrigin(
  request: Request,
  url: URL
): Response | null {
  return forbiddenResponse(
    verifyRequestOrigin(request, url.origin, trustedOrigins(url))
  );
}

/** JSON の本文の大きさの上限。題・説明・設定などを受ける口はこれで足りる。 */
export const JSON_BODY_BYTES = 256 * 1024;

/**
 * 作品の中身を受ける口の、JSON の本文の大きさの上限 (ADR 1283)。まとめて送る組 (4MB —
 * `run-group.ts`) より大きく、読み込んでも Worker のメモリ (128MB) に収まる値。
 */
export const SKETCH_BODY_BYTES = 16 * 1024 * 1024;

/** 本文を JSON として読む。大きすぎれば 413、壊れていれば 400 を返す。 */
export async function readJsonBody(
  request: Request,
  limit: number = JSON_BODY_BYTES
): Promise<{ body: unknown } | { response: Response }> {
  try {
    const bytes = await readBodyLimited(request, limit);
    if (bytes === null) {
      return {
        response: jsonError(413, "too_large", "送る内容が大きすぎます"),
      };
    }
    return { body: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    return {
      response: jsonError(400, "invalid_body", "本文を解釈できませんでした"),
    };
  }
}
