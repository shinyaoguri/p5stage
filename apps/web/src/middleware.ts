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
 * 本体のホストでは、ページへ渡す前にクラスの頃の URL をスタジオの URL へ転送する
 * (`legacyRedirect` — #282)。ページの応答には、Astro が付けた CSP を実行時の値で
 * 仕上げて返す (`withRuntimeCsp` — ADR 0075)。
 */

import {
  ASSET_ROUTE_PREFIX,
  OriginConfigError,
  ROBOTS_PATH,
  THUMBNAIL_ROUTE_PREFIX,
  closedRobotsTxt,
  resolveOrigins,
  robotsResponse,
  siteRobotsTxt,
} from "@p5stage/shared";
import { defineMiddleware } from "astro:middleware";
import { env } from "cloudflare:workers";

import {
  assetsOrigin,
  configuredAssetsOrigin,
  isAssetsHost,
} from "./lib/assets/delivery-origin";
import { CSP_HEADER, createCspNonce, finalizeCsp } from "./lib/csp/policy";
import { drainRequestBody } from "./lib/http/body";
import { sketchOriginTemplate } from "./lib/preview/run-origin";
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
function legacyRedirect(
  request: Request,
  url: URL,
  onAssetsHost: boolean
): Response | null {
  if (onAssetsHost) return null;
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

/**
 * 本体のページの応答 (Astro が CSP を付けたもの) だけを仕上げる (ADR 0075)。API の
 * JSON には Astro の CSP が付かないので触らない。配信ホストのアセットは自前の CSP
 * (`default-src 'none'; sandbox`) を持つので、ホストで先に外す。
 */
function withRuntimeCsp(
  response: Response,
  url: URL,
  onAssetsHost: boolean
): Response {
  if (onAssetsHost) return response;
  const header = response.headers.get(CSP_HEADER);
  if (header === null) return response;
  const finalized = finalizeCsp(header, {
    previewOrigin: previewOrigin(url),
    sketchOriginSource: sketchOriginSource(url),
    assetsOrigin: assetsOrigin(),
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

export const onRequest = defineMiddleware(async (context, next) => {
  const onAssetsHost = isAssetsHost(context.url);
  // robots.txt はどちらのホストでも振り分けの前に答える (#680 / ADR 0107)。本体は AI の
  // 学習用クローラだけを断り、配信ホストは検索にも載せる理由が無いのですべてのクローラを断る。
  if (context.url.pathname === ROBOTS_PATH) {
    await drainRequestBody(context.request);
    return robotsResponse(onAssetsHost ? closedRobotsTxt() : siteRobotsTxt());
  }
  const wantsAsset = DELIVERY_PREFIXES.some((prefix) =>
    context.url.pathname.startsWith(prefix)
  );

  // 配信ホストでは配信するものだけ、本体ではそれ以外だけ。
  // 「無い」とだけ答える (どちらのホストに何があるかを説明しない)。
  const response =
    onAssetsHost === wantsAsset
      ? (legacyRedirect(context.request, context.url, onAssetsHost) ??
        withRuntimeCsp(await next(), context.url, onAssetsHost))
      : new Response(null, { status: 404 });

  // 応答を作った後に、誰も読まなかった本文を読み捨てる (#38)。
  // 弾くエンドポイントは本文を見る前に断るので、この形はここを通る要求のあちこちで
  // 起きる。
  await drainRequestBody(context.request);

  return response;
});
