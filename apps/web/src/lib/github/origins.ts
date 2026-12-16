/**
 * GitHub の宛先 (Phase 2-7 / ADR 0013)。
 *
 * 本番では定数。差し替えを用意してあるのは E2E のためで、**GitHub を叩くのは Worker**
 * (ADR 0010) である以上、ブラウザ側の仕掛け (Playwright の `page.route` など) では
 * 通しを踏めないため。宛先を替えられて初めて、ログインから保存までを実ブラウザで
 * 追える。開発サーバのデモモードも同じ偽 GitHub に繋ぐ (ADR 0053)。
 *
 * 受け付けるのは**ローカルの宛先だけ**。この値は「利用者のアクセストークンを添えて
 * 叩く先」なので、設定を 1 つ間違えた (あるいは書き換えられた) だけでトークンが
 * 外部のホストへ流れる形は作らない。外向きの宛先を渡されたら黙って既定へ倒す。
 */

import { loopbackOrigin } from "../http/loopback-origin";

/** GitHub REST API。 */
export const GITHUB_API_ORIGIN = "https://api.github.com";

/** OAuth の認可とトークン交換。API とはホストが違う。 */
export const GITHUB_WEB_ORIGIN = "https://github.com";

/**
 * Gist の Git (Smart HTTP) の宛先 (#980 / ADR 0152)。`<宛先>/<Gist ID>.git` が Gist の
 * リポジトリ。
 */
export const GIST_GIT_ORIGIN = "https://gist.github.com";

export interface GitHubOrigins {
  readonly api: string;
  readonly web: string;
  /** Gist の Git (Smart HTTP)。 */
  readonly git: string;
}

const DEFAULT_ORIGINS: GitHubOrigins = {
  api: GITHUB_API_ORIGIN,
  web: GITHUB_WEB_ORIGIN,
  git: GIST_GIT_ORIGIN,
};

/**
 * 宛先を決める。差し替えが無効なら本物の GitHub。
 *
 * 受け付けるのはループバックだけ (`loopbackOrigin`)。同じ判定を閲覧数の集計
 * (Cloudflare の SQL API — ADR 0033) も使うので、判定そのものは共有の場所に置く。
 *
 * テストダブルは 1 つのサーバで API・OAuth・Git を受ける (パスが重ならない)。
 * 本物は 3 ホストに分かれるので、既定だけ 3 つ持つ。
 */
export function resolveGitHubOrigins(
  override: string | null | undefined
): GitHubOrigins {
  const origin = loopbackOrigin(override);
  return origin === null
    ? DEFAULT_ORIGINS
    : { api: origin, web: origin, git: origin };
}
