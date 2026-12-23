/**
 * cast の顔のオリジン (#673 / ADR 0081 決定 1・2)。
 *
 * `cast.p5stage.org` は本体と同じ Worker の 3 つ目の顔で、ホスト名で振り分ける (ADR 0014 の
 * アセット配信と同じ作法 — `lib/assets/delivery-origin.ts`)。cast の画面は本体の API を
 * `credentials: 'include'` で呼び、本体はその要求を CORS と出どころの検査で cast に限って
 * 受ける。**cast の画面では他人のコードを一切動かさない** (作品は使い捨ての実行オリジン
 * `c-<鍵>` の中で動く) ので、本体が cast を信頼しても実行環境へ穴は開かない。
 */

import {
  OriginConfigError,
  resolveCastOrigin,
  resolveCastRunOriginTemplate,
  resolveOrigins,
  type Origins,
  type SketchOriginTemplate,
} from "@p5stage/shared";
import { env } from "cloudflare:workers";

import { configuredAssetsOrigin } from "../assets/delivery-origin";
import { sketchOriginTemplate } from "../preview/run-origin";

function value(name: string): string {
  const values = env as unknown as Record<string, string | undefined>;
  return values[name] ?? "";
}

/** cast の顔のオリジンの設定値。未設定なら空文字 (cast の顔を出さない)。 */
export function configuredCastOrigin(): string {
  return value("PUBLIC_CAST_ORIGIN");
}

/**
 * 要求の振り分けに使う、正規化した cast のオリジン。未設定・URL として読めないなら null
 * (「cast のホストではない」に倒れる。本体は動く)。
 */
function castHostOrigin(): string | null {
  const raw = configuredCastOrigin().trim();
  if (raw === "") return null;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

/** その要求は cast のホスト宛てか。 */
export function isCastHost(url: URL): boolean {
  const origin = castHostOrigin();
  return origin !== null && url.origin === origin;
}

/** 本体のホストから見た、ほかの顔と実行環境のオリジン。 */
function originsFrom(web: string): Origins {
  return resolveOrigins({
    web,
    preview: env.PUBLIC_PREVIEW_ORIGIN,
    assets: configuredAssetsOrigin() || null,
  });
}

/**
 * 本体が信頼する cast のオリジン (CORS と出どころの検査に使う)。本体のホストの要求の
 * オリジン (`webOrigin`) と並べて確かめ、未設定・設定が壊れていれば null (cast を信頼しない)。
 */
export function trustedCastOrigin(webOrigin: string): string | null {
  const raw = configuredCastOrigin().trim();
  if (raw === "") return null;
  try {
    return resolveCastOrigin(raw, originsFrom(webOrigin));
  } catch (error) {
    if (error instanceof OriginConfigError) return null;
    throw error;
  }
}

/**
 * 本体のホストの要求で、本体のほかに名指しで信頼するオリジンの一覧 (出どころの検査と
 * ログインの戻り先に渡す)。cast を信頼しないなら空。
 */
export function trustedOrigins(url: URL): string[] {
  const cast = trustedCastOrigin(url.origin);
  return cast === null ? [] : [cast];
}

/** cast の顔から見たオリジン。 */
export interface CastFaceOrigins {
  /** 本体のオリジン (API とログインの宛先) */
  readonly web: string;
  /** cast の顔のオリジン */
  readonly cast: string;
  /**
   * 使い捨ての実行オリジンをまとめた CSP の値 (例 `https://*.p5stage.org`)。テンプレートが
   * 空なら null (作品を動かせない)。
   */
  readonly runSource: string | null;
  /** 使い捨ての実行オリジンのテンプレート。画面が作品を読み込むたびに鍵を入れる。 */
  readonly runTemplate: SketchOriginTemplate | null;
}

/**
 * cast の顔から見たオリジン。cast のホストでは要求の URL から本体のオリジンを引けないので、
 * 設定 (`PUBLIC_WEB_ORIGIN`) から引く。
 *
 * @throws {OriginConfigError} 設定が不正なとき (画面で知らせる)
 */
export function castFaceOrigins(): CastFaceOrigins {
  const origins = originsFrom(value("PUBLIC_WEB_ORIGIN"));
  const cast = resolveCastOrigin(configuredCastOrigin(), origins);
  const sketch = sketchOriginTemplate(origins);
  const run = resolveCastRunOriginTemplate(
    value("PUBLIC_CAST_RUN_ORIGIN_TEMPLATE"),
    { ...origins, cast },
    sketch
  );
  return {
    web: origins.web,
    cast,
    runSource: run?.source ?? null,
    runTemplate: run,
  };
}
