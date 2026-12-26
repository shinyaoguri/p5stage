import { OriginConfigError, resolveOrigins } from "@p5stage/shared";
import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";

import { configuredAssetsOrigin } from "../../lib/assets/delivery-origin";
import { runHealthChecks } from "../../lib/health/checks";
import { reuseRecent } from "../../lib/health/recent";

export const prerender = false;

/**
 * ヘルスチェックの Durable Object の名前。作品の id (`idFromName(sketchId)`・16 文字・
 * `lib/sketches/id.ts`) とは長さが違うので重ならない。
 */
const HEALTH_CHANNEL_NAME = "__health__";
/** R2 で `head` するキー。置かれない前提で、`null` が返れば読めている。 */
const HEALTH_R2_KEY = "__health__/probe";

const NO_STORE = { "Cache-Control": "no-store" };

/** 依存の確認。続けて叩かれても、依存へは数秒に 1 回しか届かせない (ADR 1283)。 */
const check = reuseRecent(() => {
  const channel = env.SKETCH_CHANNEL;
  return runHealthChecks({
    d1: () => env.DB.prepare("SELECT 1").first(),
    content: () => env.CONTENT.head(HEALTH_R2_KEY),
    blobs: () => env.BLOBS.head(HEALTH_R2_KEY),
    live: () => channel.get(channel.idFromName(HEALTH_CHANNEL_NAME)).ping(),
  });
});

/**
 * 疎通確認用。外形監視 (Upptime・ADR 0050) が定期的に叩く。
 *
 * - オリジン構成 (本体 / 実行 iframe / アセット — 要件 5.1 / ADR 0014) が妥当か。
 *   誤っていれば 500
 * - 依存 (D1・R2・Durable Object) に届くか。1 つでも落ちていれば 503
 */
export const GET: APIRoute = async ({ url }) => {
  let origins;
  try {
    origins = resolveOrigins({
      web: url.origin,
      preview: env.PUBLIC_PREVIEW_ORIGIN,
      assets: configuredAssetsOrigin(),
    });
  } catch (error) {
    if (error instanceof OriginConfigError) {
      return Response.json(
        { status: "misconfigured", error: error.message },
        { status: 500, headers: NO_STORE }
      );
    }
    throw error;
  }

  const report = await check();
  return Response.json(
    { ...report, origins },
    { status: report.status === "ok" ? 200 : 503, headers: NO_STORE }
  );
};
