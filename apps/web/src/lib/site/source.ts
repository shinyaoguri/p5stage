/**
 * このサービスのソースの入手経路 (AGPL 13 条 / ADR 0022)。
 *
 * ネットワーク越しに使わせる以上、画面からソースへ辿れる必要がある。出し先は
 * 2 か所 — サイト共通のフッター (`SiteFooter.astro`) と、エディタのアカウント
 * メニュー (`account-panel.ts`)。行き先と表記がずれないよう、ここを両方が見る。
 *
 * サーバ側の値に依らない定数だけを置く (エディタの初期 JS にも入るので)。
 */

/** ソースコードの置き場 (GitHub の公開リポジトリ)。 */
export const SOURCE_CODE_URL = "https://github.com/shinyaoguri/p5stage";

/** ライセンス本文 (リポジトリ直下の `LICENSE`)。 */
export const SOURCE_LICENSE_URL = `${SOURCE_CODE_URL}/blob/main/LICENSE`;

/** ライセンスの名前 (SPDX 識別子)。 */
export const SOURCE_LICENSE = "AGPL-3.0";
