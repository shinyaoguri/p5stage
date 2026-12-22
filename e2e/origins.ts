/**
 * E2E で立てる 2 つのサーバのオリジン。
 *
 * 「本体と実行環境が別オリジンであること」自体が検証対象なので (要件 5.1 /
 * ADR 0007)、テスト側もオリジンを 2 つ持つ。playwright.config.ts はここの値で
 * サーバを起動し、テストはここの値で「どちらのオリジンか」を確かめる。
 *
 * ポートは開発用のサーバ (astro dev の 4321 / preview の 8788) と分けてある。
 * E2E を回すたびに開発サーバを止めなくて済むようにするため。
 */

export const WEB_PORT = 8790;
export const PREVIEW_PORT = 8791;

/**
 * 偽 GitHub (`fake-github/server.ts`)。
 *
 * ログインと保存の通しを踏むには GitHub とのやり取りが要り、それは Worker の中で起きる
 * (ADR 0010 / 0013)。本体の `GITHUB_TEST_ORIGIN` をここへ向ける。
 */
export const FAKE_GITHUB_PORT = 8792;

/**
 * 研究用の統計の受け口 (`apps/stats` — #825 / ADR 0126)。作品ページが送る本文を、本物の
 * 受け口に受けさせて確かめる。本体とは別のオリジンなので、作品ページの CSP の
 * `connect-src` に足したものが効いているかもここで分かる。開発用の 8793 とは分ける。
 */
export const STATS_PORT = 8794;

/**
 * 偽 CDN (`fake-cdn/server.ts` — #787)。通常の E2E のブラウザは外部の名前を引けないので、既定の
 * スケッチが読む p5.js の CDN の名前だけをここへ振り向け、npm の p5 で答える (playwright.config.ts)。
 */
export const FAKE_CDN_PORT = 8795;

/**
 * `wrangler dev` が開くデバッガの受け口。
 *
 * 固定で渡した番号が埋まっていると、`wrangler dev` は別の番号を探さずに終了する。
 *
 * **9229 の近くには置かない** (#1084)。開発サーバ (`astro dev` と、番号を渡さない
 * `wrangler dev`) は 9229 が埋まっていると 9230 から上へ順に空きを探すので、近くに置くと
 * 開発サーバを 2 つ立てただけで取られる。
 */
export const WEB_INSPECTOR_PORT = 9330;
export const PREVIEW_INSPECTOR_PORT = 9331;
export const STATS_INSPECTOR_PORT = 9332;

/**
 * E2E が塞ぐポートの一覧。回す前の占有の確認 (`port-occupancy.ts` — #58) がここを読む。
 *
 * **ポートを足したらここにも足す。** 載っていないポートは、他の worktree に
 * 取られていても気付けない。`role` は止めたときのメッセージに出す呼び名、`inspectorOf` は
 * inspector を開くサーバの HTTP のポート (どう使うかは `port-occupancy.ts` の `WatchedPort`)。
 */
export const E2E_PORTS = [
  { port: WEB_PORT, role: "web" },
  { port: PREVIEW_PORT, role: "preview" },
  { port: FAKE_GITHUB_PORT, role: "偽 GitHub" },
  { port: STATS_PORT, role: "研究用の統計の受け口" },
  { port: FAKE_CDN_PORT, role: "偽 CDN" },
  {
    port: WEB_INSPECTOR_PORT,
    role: "web の inspector",
    inspectorOf: WEB_PORT,
  },
  {
    port: PREVIEW_INSPECTOR_PORT,
    role: "preview の inspector",
    inspectorOf: PREVIEW_PORT,
  },
  {
    port: STATS_INSPECTOR_PORT,
    role: "受け口の inspector",
    inspectorOf: STATS_PORT,
  },
] as const;

/** 本体 (エディタ・ギャラリー・API)。 */
export const WEB_ORIGIN = `http://localhost:${WEB_PORT}`;

/** 研究用の統計の受け口。 */
export const STATS_ORIGIN = `http://localhost:${STATS_PORT}`;

/** 実行 iframe を配信するオリジン。 */
export const PREVIEW_ORIGIN = `http://localhost:${PREVIEW_PORT}`;

/**
 * アセットを配るオリジン (ADR 0014)。
 *
 * 本番は本体と同じ Worker に別のホスト名を足す形なので、E2E も**同じサーバに
 * 別のホスト名で当てる**。`localhost` と `127.0.0.1` はブラウザから見て別オリジン
 * なので、プロセスを 1 つも増やさずに「同じ Worker の 2 つの顔」を再現できる
 * (サーバをもう 1 つ立てると、ローカルの D1 / R2 を 2 プロセスで掴むことになる)。
 */
export const ASSETS_ORIGIN = `http://127.0.0.1:${WEB_PORT}`;

/**
 * 作品ごとの実行オリジンのテンプレート (#628 / ADR 0103)。`*.localhost` はブラウザが
 * loopback に解決し、安全なコンテキストとして扱う (Service Worker も動く)。preview の
 * Worker はホスト名で分けないので、どの `s-<鍵>.localhost` にも同じ Worker が答える。
 */
export const SKETCH_ORIGIN_TEMPLATE = `http://s-{key}.localhost:${PREVIEW_PORT}`;

/**
 * cast の顔 (#673 / ADR 0081 決定 1)。アセットと同じく、本体と同じサーバに別のホスト名で
 * 当てる (`*.localhost` はブラウザが loopback に解決する)。
 */
export const CAST_ORIGIN = `http://cast.localhost:${WEB_PORT}`;

/**
 * cast の使い捨ての実行オリジンのテンプレート (#673 / ADR 0081 決定 5)。作品の実行
 * オリジンと同じく preview の Worker が答える。
 */
export const CAST_RUN_ORIGIN_TEMPLATE = `http://c-{key}.localhost:${PREVIEW_PORT}`;

/**
 * GitHub の代わりに答えるオリジン。
 *
 * 本体はループバック宛てしか受け付けないので (`lib/github/origins.ts`)、
 * ここを別ホストに変えると差し替えごと無効になり、本物の GitHub を叩きにいく。
 */
export const FAKE_GITHUB_ORIGIN = `http://localhost:${FAKE_GITHUB_PORT}`;
