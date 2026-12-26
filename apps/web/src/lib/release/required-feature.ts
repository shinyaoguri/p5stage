/**
 * 中身を開くのに要る機能の印 (#1237 / ADR 1214 の追記)。
 *
 * Beta と本番は同じ作品とステージを扱う。先行機能が中身 (作品のファイル、ステージの `scene`) に
 * 新しい項目を混ぜるときは、行の `required_feature` に機能の名前を書く。その機能を提供していない版は、
 * 知らない項目を落とさないよう、開かず書き換えない。一般公開に進めた機能の印は効かなくなる。
 */

import { env } from "cloudflare:workers";

import { jsonError } from "../http/api";
import { workerEnvironment } from "../http/edge-cache";
import { webEnvironment } from "../http/environment";
import type { Locale } from "../i18n/locale";
import { sketchMessages } from "../i18n/sketch";
import { offered } from "./access";
import { isFeature, phaseOf } from "./stages";

/** 印の付いた中身を、この版で扱えるか。知らない名前は扱えない側に倒す。 */
export function featureOffered(required: string | null): boolean {
  if (required === null) return true;
  if (!isFeature(required)) return false;
  const environment = webEnvironment(env as unknown as Record<string, unknown>);
  return environment !== null && offered(environment, phaseOf(required));
}

/** 開けない理由。Beta でも扱えないのは、Beta を前の版へ戻したとき。 */
export function needsBetaMessage(
  kind: "sketch" | "stage",
  locale: Locale = "ja"
): string {
  const t = sketchMessages(locale);
  return workerEnvironment() === "beta"
    ? t.needsNewerBeta(kind)
    : t.needsBeta(kind);
}

/** 扱えない中身への要求を断る応答。扱えるなら null。 */
export function refuseUnsupported(
  required: string | null,
  kind: "sketch" | "stage"
): Response | null {
  return featureOffered(required)
    ? null
    : jsonError(409, "needs_beta", needsBetaMessage(kind));
}
