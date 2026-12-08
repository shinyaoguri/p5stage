/**
 * 利用規約に同意するエンドポイント (#290 / ADR 0045)。
 *
 * 本文は `{ version }` — 同意の画面・ダイアログが示していた規約の版。**今の版と違えば
 * 409 で断る** (`terms_version_mismatch`)。古い文面を出したままの画面からの同意を、
 * 新しい版への同意として数えないため。画面は読み直して今の版を見せ直す。
 *
 * 記録は追記だけ (`terms_acceptances`)。同じ版へ二度同意しても成功 (204) で、
 * 最初の同意時刻が残る。
 *
 * 規約の版が無い (未公開の) 間は、同意を受け付ける相手が無いので 404 `terms_disabled`。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
} from "../../../lib/http/api";
import { readTermsVersion } from "../../../lib/legal/config";
import { recordTermsAcceptance } from "../../../lib/legal/store";

export const prerender = false;

export const POST: APIRoute = async ({ request, url }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const current = readTermsVersion();
  if (current === null) {
    return jsonError(404, "terms_disabled", "利用規約はまだ公開していません");
  }

  const parsed = await readJsonBody(request);
  if ("response" in parsed) return parsed.response;

  const version =
    typeof parsed.body === "object" && parsed.body !== null
      ? (parsed.body as Record<string, unknown>).version
      : undefined;
  if (typeof version !== "string" || version.length === 0) {
    return jsonError(400, "invalid_input", "version は規約の版の文字列です");
  }
  if (version !== current) {
    return jsonError(
      409,
      "terms_version_mismatch",
      "利用規約が改訂されました。新しい規約を読んでから同意してください"
    );
  }

  await recordTermsAcceptance(
    env.DB,
    auth.session.user.id,
    current,
    Date.now()
  );
  return new Response(null, {
    status: 204,
    headers: { "Cache-Control": "no-store" },
  });
};
