/**
 * ホスト名で「どの顔で応じるか」を分ける (ADR 0014)。
 *
 * 本体 (p5stage.org) とアセット配信 (assets.p5stage.org) は同じ Worker だが、
 * ブラウザから見れば別オリジンで、置いているものの性質も違う — 本体は自分たちの
 * 画面と API、配信は**他者がアップロードした中身**。
 *
 * どちらのホストでも両方が出てしまうと、オリジンを分けた意味が半分無くなる
 * (本体のホストから他者のアセットが配られ、配信のホストでログインの入口が開く)。
 * 混ざらないことをここで固定する。
 *
 * セッション cookie は `__Host-` なので配信ホストには届かない (ADR 0008)。
 * つまりこの振り分けが漏れても認証情報は渡らないが、**漏れないことを
 * コードで示せる**ようにこの層を置く。
 *
 * 3 つ目の顔は cast (cast.p5stage.org — #673 / ADR 0081 決定 1)。cast のホストでは
 * `src/pages/cast/` のページだけを出す (パス `/x` を `/cast/x` に書き換えて渡す)。本体の
 * ホストからは `/cast/` を出さない。cast の画面は本体の API を credentials 付きで呼ぶので、
 * 本体のホストの `/api/` は cast のオリジンにだけ CORS を開く (`withCastCors`)。
 *
 * 本体のホストでは、ページへ渡す前にクラスの頃の URL をスタジオの URL へ転送する
 * (`legacyRedirect` — #282)。ページの応答には、Astro が付けた CSP を実行時の値で
 * 仕上げて返す (`withRuntimeCsp` — ADR 0075)。
 */

import {
  ASSET_ROUTE_PREFIX,
  AI_TRAINING_CRAWLERS,
  OriginConfigError,
  ROBOTS_PATH,
  THUMBNAIL_ROUTE_PREFIX,
  closedRobotsTxt,
  resolveOrigins,
  robotsResponse,
  siteRobotsTxt,
} from "@p5stage/shared";
import type { MiddlewareNext } from "astro";
import { defineMiddleware } from "astro:middleware";
import { env } from "cloudflare:workers";

import {
  assetsOrigin,
  configuredAssetsOrigin,
  isAssetsHost,
} from "./lib/assets/delivery-origin";
import {
  castFaceOrigins,
  isCastHost,
  trustedCastOrigin,
} from "./lib/cast/cast-origin";
import { castApiUnavailable } from "./lib/cast/release";
import { CSP_HEADER, createCspNonce, finalizeCsp } from "./lib/csp/policy";
import {
  WEB_ANALYTICS_SCRIPT_ORIGIN,
  WEB_ANALYTICS_SEND_ORIGIN,
} from "./lib/analytics/web-analytics";
import { requestedLocale } from "./lib/i18n/routing";
import {
  canUseOperation,
  castOffered,
  stageEntranceOffered,
} from "./lib/release/access";
import { betaClosed, closedBetaResponse } from "./lib/release/beta-closed";
import { betaWriteRefused } from "./lib/release/beta-writes";
import { currentSession } from "./lib/session/context";
import { drainRequestBody } from "./lib/http/body";
import { negotiatePage } from "./lib/http/markdown-response";
import { sketchOriginTemplate } from "./lib/preview/run-origin";
import { getPublicSketchSummary } from "./lib/sketches/store";
import { legacyClassRedirect } from "./lib/studios/paths";

/**
 * 配信ホストから出すもの。
 *
 * アセットの実体 (3-3) と、実行結果のサムネイル (4-4)。どちらも**利用者の
 * ブラウザから来たバイト列**で、本体のオリジンから配らない理由が同じ。
 */
const DELIVERY_PREFIXES = [ASSET_ROUTE_PREFIX, THUMBNAIL_ROUTE_PREFIX];

/**
 * クラスの頃の画面の URL (`/classes`・`/c/<id>`・`/c/<id>/join/<token>`) を、スタジオの
 * URL へ 301 で転送する (#282 / ADR 0043 の決定 1)。すでに配られた招待 URL や
 * ブックマークを切らないため。当たらなければ null (ふだんどおり先へ進む)。
 *
 * 旧ルートのページを薄く残す形にせず、ここで受ける。ページのファイルを残すと、改名した
 * ページ (`pages/studios/**`) が履歴の上で旧ページのコピーになり、`git log --follow` で
 * 辿れなくなるため。転送先の組み立ては `legacyClassRedirect` の純関数 (単体テストあり)。
 *
 * 画面を開く GET / HEAD だけを転送する (旧 URL は画面しか持っていなかった)。ID の形も
 * 鍵も確かめずに転送するが、転送先が同じ規則 (所属者にだけ見せる・鍵が合わなければ
 * 404) で答えるので、ここで先に断っても隠せるものは増えない。URL に招待の鍵が入るので、
 * 転送の応答も共有キャッシュに載せない。
 */
function legacyRedirect(request: Request, url: URL): Response | null {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const target = legacyClassRedirect(url.pathname);
  if (target === null) return null;
  return new Response(null, {
    status: 301,
    headers: { Location: target, "Cache-Control": "private, no-store" },
  });
}

/**
 * 実行 iframe のオリジン。設定が壊れていれば null — CSP では iframe を許さず、
 * 設定エラーはエディタと作品ページが画面で知らせる (SketchGrid と同じ扱い)。
 */
function previewOrigin(url: URL): string | null {
  try {
    return resolveOrigins({
      web: url.origin,
      preview: env.PUBLIC_PREVIEW_ORIGIN,
    }).preview;
  } catch (error) {
    if (error instanceof OriginConfigError) return null;
    throw error;
  }
}

/**
 * 作品ごとの実行オリジン (#628) をまとめた CSP の値。分けていない・設定が壊れていれば
 * null — CSP では作品ごとの iframe を許さず、設定エラーは作品ページが画面で知らせる。
 */
function sketchOriginSource(url: URL): string | null {
  try {
    const origins = resolveOrigins({
      web: url.origin,
      preview: env.PUBLIC_PREVIEW_ORIGIN,
      assets: configuredAssetsOrigin() || null,
    });
    return sketchOriginTemplate(origins)?.source ?? null;
  } catch (error) {
    if (error instanceof OriginConfigError) return null;
    throw error;
  }
}

/** どの顔で来た要求か。 */
type Face = "web" | "assets" | "cast";

function faceOf(url: URL): Face {
  if (isAssetsHost(url)) return "assets";
  if (isCastHost(url)) return "cast";
  return "web";
}

/** cast の顔のページ。cast のホストの `/x` は、ページの置き場の `/cast/x` で答える。 */
const CAST_PAGES_PREFIX = "/cast";

function isCastPagePath(pathname: string): boolean {
  return (
    pathname === CAST_PAGES_PREFIX ||
    pathname.startsWith(`${CAST_PAGES_PREFIX}/`)
  );
}

/**
 * 本体のページの応答 (Astro が CSP を付けたもの) だけを仕上げる (ADR 0075)。API の
 * JSON には Astro の CSP が付かないので触らない。配信ホストのアセットは自前の CSP
 * (`default-src 'none'; sandbox`) を持つので、ホストで先に外す。
 *
 * cast の顔のページは、作品の実行 iframe の代わりに使い捨ての実行オリジン (`c-<鍵>`) を
 * 埋め込み、本体の API を呼ぶ (#673)。設定が壊れていれば iframe も本体への接続も許さず、
 * 画面が設定エラーを知らせる。
 */
function withRuntimeCsp(
  response: Response,
  url: URL,
  face: Face,
  locals?: App.Locals
): Response {
  if (face === "assets") return response;
  const header = response.headers.get(CSP_HEADER);
  if (header === null) return response;
  const finalized =
    face === "cast"
      ? finalizeCsp(header, castCspSources())
      : finalizeCsp(header, {
          previewOrigin: previewOrigin(url),
          sketchOriginSource: sketchOriginSource(url),
          assetsOrigin: assetsOrigin(),
          // 研究用の統計の受け口 (#825 / ADR 0126)。送り先を持つ作品ページだけが入れる。
          // 運営用の Web Analytics の送信先 (#828)。読み込む `/` と `/explore` だけが入れる。
          connectSources: [
            ...(locals?.researchStatsOrigin === undefined
              ? []
              : [locals.researchStatsOrigin]),
            ...(locals?.webAnalytics === true
              ? [WEB_ANALYTICS_SEND_ORIGIN]
              : []),
          ],
          // エディタで本人のスクリプトを Blob URL から読む (#491)。`/edit` だけが入れる。
          scriptSources: [
            ...(locals?.webAnalytics === true
              ? [WEB_ANALYTICS_SCRIPT_ORIGIN]
              : []),
            ...(locals?.editorScripts === true ? ["blob:"] : []),
          ],
          nonce: createCspNonce(),
        });
  // ページの応答のヘッダーは書き換えられない (immutable) ことがあるので、作り直す。
  const headers = new Headers(response.headers);
  headers.set(CSP_HEADER, finalized);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** cast の顔のページの CSP に足すもの。 */
function castCspSources() {
  const nonce = createCspNonce();
  try {
    const origins = castFaceOrigins();
    return {
      previewOrigin: null,
      sketchOriginSource: origins.runSource,
      assetsOrigin: assetsOrigin(),
      // 手元の同期 (#1422) の WebSocket。`https:` のオリジンの指定は `wss:` を含まない。
      connectSources: [origins.web, origins.web.replace(/^http/, "ws")],
      nonce,
    };
  } catch (error) {
    if (!(error instanceof OriginConfigError)) throw error;
    return { previewOrigin: null, assetsOrigin: null, nonce };
  }
}

/**
 * 本体のホストの API に、cast の顔からの要求に限って CORS を開く (#673 / ADR 0081 決定 2)。
 * `Origin` が信頼した cast のオリジンと一致しなければ null (今までどおり答える)。
 *
 * preflight (`OPTIONS`) にはここで答える。状態を変える要求の出どころは、各 API が
 * `rejectForeignOrigin` で別に確かめる (CORS は読めるかどうかだけを決める)。
 */
function castCorsOrigin(request: Request, url: URL): string | null {
  if (!url.pathname.startsWith("/api/")) return null;
  const origin = request.headers.get("Origin");
  if (origin === null) return null;
  const cast = trustedCastOrigin(url.origin);
  return cast !== null && origin === cast ? cast : null;
}

const CORS_ALLOWED_METHODS = "GET, HEAD, POST, PUT, PATCH, DELETE";
const CORS_ALLOWED_HEADERS = "Content-Type";
const CORS_MAX_AGE_SECONDS = "600";

function castPreflight(cast: string): Response {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": cast,
      "Access-Control-Allow-Credentials": "true",
      "Access-Control-Allow-Methods": CORS_ALLOWED_METHODS,
      "Access-Control-Allow-Headers": CORS_ALLOWED_HEADERS,
      "Access-Control-Max-Age": CORS_MAX_AGE_SECONDS,
      Vary: "Origin",
      "Cache-Control": "no-store",
    },
  });
}

function withCastCors(response: Response, cast: string): Response {
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", cast);
  headers.set("Access-Control-Allow-Credentials", "true");
  headers.append("Vary", "Origin");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** 本体のホストの要求に答える。 */
async function serveWeb(
  request: Request,
  url: URL,
  next: MiddlewareNext,
  locals: App.Locals,
  routePattern: string
): Promise<Response> {
  const cast = castCorsOrigin(request, url);
  if (cast !== null) {
    if (request.method === "OPTIONS") return castPreflight(cast);
    // 断る理由を Cast の画面が読めるように、CORS は付けて返す。
    const refused = castApiUnavailable(request, url);
    if (refused !== null) return withCastCors(refused, cast);
  }

  const render = async () => {
    // トップ・作者の棚と共通ナビは同じ条件。匿名で見える環境ではセッションを引かない。
    const restricted =
      !url.pathname.startsWith("/api/") &&
      !(
        canUseOperation(request, null, { kind: "stage.view" }) &&
        canUseOperation(request, null, { kind: "studio.view" }) &&
        canUseOperation(request, null, { kind: "live.view" })
      );
    locals.hideStageEntrance = !stageEntranceOffered(request);
    // まだ出していない環境では隠すだけにする。`restricted` に混ぜると、本番の共有キャッシュが止まる。
    locals.hideCollections = !canUseOperation(request, null, {
      kind: "collection.view",
    });
    locals.hideNotices = !canUseOperation(request, null, {
      kind: "notice.view",
    });
    if (restricted) {
      const session = await currentSession(request, Date.now());
      locals.hideStages = !canUseOperation(request, session, {
        kind: "stage.view",
      });
      locals.hideStageEntrance ||= locals.hideStages;
      locals.hideStudios = !canUseOperation(request, session, {
        kind: "studio.view",
      });
      locals.hideLive = !canUseOperation(request, session, {
        kind: "live.view",
      });
      locals.hideCollections = !canUseOperation(request, session, {
        kind: "collection.view",
      });
    }
    const response = withRuntimeCsp(await next(), url, "web", locals);
    if (!restricted) return response;
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "private, no-store");
    return new Response(response.body, { status: response.status, headers });
  };
  if (url.pathname.startsWith("/api/")) {
    const response =
      betaWriteRefused(request, routePattern) ?? (await render());
    // WebSocket の応答 (101) は作り直せない。CORS も要らない。
    return cast === null || response.status === 101
      ? response
      : withCastCors(response, cast);
  }
  if (url.pathname === "/llms.txt") return render();
  return (
    legacyRedirect(request, url) ??
    negotiatePage(request, url, requestedLocale(request), render, {
      cache: (caches as unknown as { readonly default: Cache }).default,
      limiter: env.MARKDOWN_RATE_LIMITER,
      load: (id) => getPublicSketchSummary(env.DB, id),
    })
  );
}

/**
 * cast の顔のページで答える。
 *
 * この環境で提供していなければ、どのパスでも案内だけを 403 で返す (#1203)。開いたままの画面が後から
 * 読むスクリプトは、ページより手前で配られるので止まらない。
 */
async function serveCast(
  request: Request,
  url: URL,
  next: MiddlewareNext,
  locals: App.Locals
): Promise<Response> {
  const page = (path: string) => next(`${CAST_PAGES_PREFIX}${path}`);
  if (castOffered(request))
    return withRuntimeCsp(
      await page(`${url.pathname}${url.search}`),
      url,
      "cast"
    );
  locals.castClosed = true;
  const response = withRuntimeCsp(await page("/"), url, "cast");
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "private, no-store");
  return new Response(response.body, { status: 403, headers });
}

// 製品名の一致だけを見る。Googlebot や検索・利用者の依頼による取得は通す。
const trainingAgents = new Set(
  AI_TRAINING_CRAWLERS.map((name) => name.toLowerCase())
);

export const onRequest = defineMiddleware(async (context, next) => {
  const { request, url } = context;
  const face = faceOf(url);
  const { locale, base, bilingual } = requestedLocale(request);
  context.locals.locale = locale;
  context.locals.localeBase = base;
  context.locals.bilingual = bilingual;
  // robots.txt はどのホストでも振り分けの前に答える (#680 / ADR 0107)。本体は AI の
  // 学習用クローラだけを断り、配信ホストと cast は検索にも載せる理由が無いのですべての
  // クローラを断る。
  if (url.pathname === ROBOTS_PATH) {
    await drainRequestBody(request);
    return robotsResponse(face === "web" ? siteRobotsTxt() : closedRobotsTxt());
  }
  if (
    (request.method === "GET" || request.method === "HEAD") &&
    request.headers
      .get("User-Agent")
      ?.toLowerCase()
      .split(/[\s();]+/)
      .some((product) => trainingAgents.has(product.split("/", 1)[0] ?? ""))
  ) {
    return new Response(null, {
      status: 403,
      headers: { "Cache-Control": "no-store" },
    });
  }
  if (betaClosed()) {
    const closed = closedBetaResponse(request, url, face, base);
    await drainRequestBody(request);
    if (closed !== "drafts") return closed;
    context.locals.betaClosed = true;
    return withRuntimeCsp(await next("/beta-closed"), url, "web");
  }
  const wantsAsset = DELIVERY_PREFIXES.some((prefix) =>
    url.pathname.startsWith(prefix)
  );

  // 配信ホストでは配信するものだけ、cast では cast のページだけ、本体ではそれ以外だけ。
  // 「無い」とだけ答える (どのホストに何があるかを説明しない)。
  let response: Response;
  if (face === "assets") {
    response = wantsAsset
      ? withRuntimeCsp(await next(), url, face)
      : new Response(null, { status: 404 });
  } else if (face === "cast") {
    response =
      wantsAsset || url.pathname.startsWith("/api/")
        ? new Response(null, { status: 404 })
        : await serveCast(request, url, next, context.locals);
  } else {
    response =
      wantsAsset || isCastPagePath(url.pathname)
        ? new Response(null, { status: 404 })
        : await serveWeb(
            request,
            url,
            next,
            context.locals,
            context.routePattern
          );
  }

  // 応答を作った後に、誰も読まなかった本文を読み捨てる (#38)。
  // 弾くエンドポイントは本文を見る前に断るので、この形はここを通る要求のあちこちで
  // 起きる。
  await drainRequestBody(request);

  return response;
});
