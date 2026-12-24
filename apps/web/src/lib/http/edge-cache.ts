/**
 * Worker のキャッシュ (Cache API) の入口 (#1232 / ADR 1214)。
 *
 * Dev・Beta・本番の Worker は同じゾーンで動く。`caches.default` が Worker ごとに分かれるとは
 * Cloudflare の文書に書かれていないので、共有されていても値が混ざらないよう、キーに環境名を入れる。
 * Beta は本番と同じデータを扱うが、動く版が違い、値の形も違いうるので分ける。
 */

import { env } from "cloudflare:workers";

/** この Worker の環境名。本番と手元には設定が無く、どちらも `production` になる。 */
export function workerEnvironment(): string {
  const name = (env as unknown as Record<string, unknown>).P5STAGE_ENVIRONMENT;
  return typeof name === "string" ? name : "production";
}

/** 拠点のキャッシュ。Cache API の無い所 (テストなど) では null。 */
export function edgeCache(): Cache | null {
  // `caches.default` は Workers の拡張 (DOM の型には無い)。
  return typeof caches === "undefined"
    ? null
    : (caches as unknown as { readonly default: Cache }).default;
}

/**
 * キャッシュのキー。外から届かないホスト名にして、どのページの URL とも重ならないようにする
 * (Cache API のキーは URL の形が要るだけで、実在しなくてよい)。
 *
 * @param space 用途ごとの名前。ホスト名の一部になる
 * @param path `/` で始まるパス
 */
export function edgeKey(space: string, path: string): Request {
  return new Request(
    `https://${workerEnvironment()}.${space}.p5stage.internal${path}`
  );
}
