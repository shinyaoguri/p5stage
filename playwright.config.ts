import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { defineConfig, devices } from "@playwright/test";

import {
  ASSETS_ORIGIN,
  CAST_ORIGIN,
  CAST_RUN_ORIGIN_TEMPLATE,
  FAKE_CDN_PORT,
  FAKE_GITHUB_ORIGIN,
  FAKE_GITHUB_PORT,
  PREVIEW_INSPECTOR_PORT,
  PREVIEW_ORIGIN,
  PREVIEW_PORT,
  SKETCH_ORIGIN_TEMPLATE,
  STATS_INSPECTOR_PORT,
  STATS_ORIGIN,
  STATS_PORT,
  WEB_INSPECTOR_PORT,
  WEB_ORIGIN,
  WEB_PORT,
} from "./e2e/origins";
import {
  FAKE_ACCOUNT_ID,
  FAKE_ANALYTICS_TOKEN,
} from "./e2e/fake-cloudflare/analytics";
import { FAKE_PUSH_VIEWERS, FAKE_VIEWER } from "./e2e/fake-github/viewer";
import { E2E_PRIVACY_VERSION, E2E_TERMS_VERSION } from "./e2e/legal";
import { P5_CDN_URL } from "./e2e/p5";
import { E2E_WEB_ANALYTICS_TOKEN } from "./e2e/web-analytics";
import { assertE2ePortsAvailable } from "./e2e/port-occupancy";
import { acquireE2eLock, shouldGuardE2eRun } from "./e2e/run-lock";

/**
 * E2E の対象は「本体 (web) と実行環境 (preview) を別オリジンで立てた構成」
 * (要件 5.1 / ADR 0007)。単体テスト (vitest) が DOM を持たない純ロジックを見るのに対し、
 * ここでは実ブラウザでしか確かめられないもの — オリジン境界・iframe の属性・
 * Worker が付けるヘッダ・Monaco と IndexedDB の実挙動 — を見る。
 *
 * サーバは astro dev ではなく **wrangler dev** で立てる。理由は 2 つ。
 *
 * - preview の `frame-ancestors` は Worker が付けるヘッダで、Worker を通さないと
 *   本番と同じ応答にならない
 * - Astro 7 の `astro dev` は常駐プロセスとして起動して即座に返るため、
 *   Playwright が起動を待てず、終了時に落とすこともできない
 *
 * オリジンは `.dev.vars` ではなく `--var` で渡す。`.dev.vars` は gitignore 済みで
 * CI には無く、手元の値にも依存させたくない。
 */
const appDir = (name: string): string =>
  fileURLToPath(new URL(`apps/${name}/`, import.meta.url));

const isCI = Boolean(process.env.CI);

/**
 * テスト対象のビルドに固定する版 (ADR 0125)。CI は `GITHUB_SHA` を持つが、手元には無い。
 * 版が無いと更新の札の照合 (ADR 0128 / #854) が始まらず、どこでも同じテストを通せないので、
 * 手元では固定の SHA を渡す。ビルド (webServer は `process.env` を引き継ぐ) とテストの
 * 両方がこの値を読む (`e2e/site-footer.spec.ts`・`e2e/update-notice.spec.ts`)。
 */
if (!/^[0-9a-f]{40}$/.test(process.env.GITHUB_SHA ?? "")) {
  process.env.GITHUB_SHA = "e2e".repeat(13) + "0";
}
// 計測用のヘッダーは専用の Worker だけが返す。通常の E2E に相乗りしない。
const classroom = process.env.CLASSROOM === "1";

/*
 * 固定ポートが他の worktree に取られていたら、サーバを掴む前に理由を出して止める (#58)。
 *
 * `npm run test:e2e` の前段ではなくここに置くのは、`npx playwright test` や
 * `test:e2e:ui` を直に打っても必ず通る場所がこの config だけだから。
 *
 * - GitHub がホストする Actions の runner では見ない。使い捨てで、ポートを取り合う相手が
 *   居ない。`CI` では見分けない (#477。判定は `shouldGuardE2eRun`)
 * - ワーカーでは見ない。ワーカーもこの config を読み直すが、その時点でポートを
 *   持っているのは自分たちのサーバで、確かめ直す意味が無い
 */
/*
 * その前に、E2E を回している worktree を 1 つに絞るロックを取る (#278)。別の
 * worktree が回していれば終わるまで待つ。ポートの検査は回し始める時点しか見られず、
 * サーバがポートを listen するまでの十数秒 (ビルド・種まき) に始めた相手を見逃す。
 * ロックはその窓を含めて終わるまで持つ。ポートの検査は、ロックの外で立てた
 * サーバ (手元の `npm run dev` など) を見分けるために残す。
 *
 * 同じ worktree の別の実行がロックを持っていたら、こちらは E2E の状態を消さない
 * (下の `RESET_PERSIST`)。
 */
let ownsE2eRun = true;
if (
  shouldGuardE2eRun(process.env) &&
  process.env.TEST_WORKER_INDEX === undefined
) {
  const ownRoot = realpathSync.native(
    fileURLToPath(new URL(".", import.meta.url))
  );
  ownsE2eRun = acquireE2eLock(ownRoot);
  assertE2ePortsAvailable(ownRoot);
}

/** 起動には両アプリのビルドが要る。CI の冷えた環境でも足りる長さにする。 */
const SERVER_TIMEOUT_MS = 180_000;

/**
 * wrangler のローカル状態の置き場。
 *
 * 既定 (`.wrangler/state`) のままだと、開発中の `npm run dev:preview` と
 * E2E のサーバが同じ SQLite を掴んで `SQLITE_BUSY` で落ちる。E2E は専用の
 * 置き場を持ち、開発サーバを止めずに回せるようにする。
 */
const PERSIST_DIR = classroom ? ".wrangler/classroom" : ".wrangler/e2e";

/**
 * 状態を持つサーバ (web と stats) は、立てる前に置き場を消してまっさらから作る (#864 /
 * `e2e/reset-persist.ts`)。別のブランチで当てたマイグレーションが残ると、名前違いの
 * マイグレーションが同じ列を足そうとして起動できない。CI と同じく毎回空から立てる。
 *
 * command の先頭に付けるので、**Playwright がそのサーバを自分で立てるときにだけ**走る
 * (立っているサーバを使い回すときは走らない)。同じ worktree の別の実行がロックを
 * 持っているとき (`ownsE2eRun` が false) は付けない — 向こうが立てている最中かもしれず、
 * 消すと向こうのマイグレーションや種を壊す。
 *
 * パスはアプリのディレクトリ (webServer の cwd) から見た相対。
 */
const RESET_PERSIST = ownsE2eRun
  ? `node ../../e2e/reset-persist.ts ${PERSIST_DIR} && `
  : "";

/**
 * 作品ページ用の種を蒔く。
 *
 * 作品を作るには GitHub の認可が要り、E2E では踏めない。しかし作品ページの
 * 表示・正典 URL への 302・キャッシュヘッダ・別オリジンでの実行は**作品が
 * 1 件も無いと確かめられない**。D1 と R2 に直に置いて、配信経路
 * (D1 のポインタ → R2 の中身) をそのまま踏ませる (ADR 0011)。
 *
 * 種の `revision_checked_at` は今なので再検証の間隔に入らない。
 * つまりこのテストの間、Worker から GitHub へは出ていかない。
 *
 * パスは apps/web から見た相対 (このコマンドは cwd: apps/web で走る)。
 */
const SEED_SQL = "../../e2e/seed.sql";
const SEED_CONTENT = "../../e2e/seed-content.json";
/** アセットを使う作品の中身 (Phase 3-3)。参照する実体は下の SEED_BLOBS。 */
const SEED_ASSET_CONTENT = "../../e2e/seed-content-assets.json";
/**
 * 旧版の中身 (Phase 4-1)。
 *
 * 履歴から過去の版を開く道 (`?rev=`) は、**写しが 2 世代ないと確かめられない**。
 * アセット側は同じ `cat.png` が別の実体を指すので、当時のマニフェストで解決されて
 * いるかが配信 URL の sha256 に出る。
 */
const SEED_CONTENT_PREV = "../../e2e/seed-content-prev.json";
const SEED_ASSET_CONTENT_PREV = "../../e2e/seed-content-assets-prev.json";

/** 種のリビジョン。本物と同じ 16 進 40 桁 (e2e/seed.sql と合わせる)。 */
const SEED_REVISION = "e2e1111111111111111111111111111111111111";
const SEED_REVISION_PREV = "e2e0000000000000000000000000000000000000";

/**
 * 種の写し (R2)。gist_id は本物と同じ 16 進 32 桁で、`e2e/seed.sql` と揃える (#81)。
 * **どの ID がどの種かは seed.sql 冒頭の対応表で引く** — 末尾 1 桁だけが違う。
 */
const SEED_OBJECTS = [
  // 公開
  ["e2e10000000000000000000000000001", SEED_REVISION, SEED_CONTENT],
  ["e2e10000000000000000000000000001", SEED_REVISION_PREV, SEED_CONTENT_PREV],
  // 限定公開
  ["e2e10000000000000000000000000002", SEED_REVISION, SEED_CONTENT],
  ["e2e10000000000000000000000000002", SEED_REVISION_PREV, SEED_CONTENT_PREV],
  // アセットを使う
  ["e2e10000000000000000000000000003", SEED_REVISION, SEED_ASSET_CONTENT],
  [
    "e2e10000000000000000000000000003",
    SEED_REVISION_PREV,
    SEED_ASSET_CONTENT_PREV,
  ],
  // 台帳を持たない作品 (Phase 4-1)。写しだけを置き、履歴は Cron に埋めさせる。
  ["e2e10000000000000000000000000004", SEED_REVISION, SEED_CONTENT],
  ["e2e10000000000000000000000000004", SEED_REVISION_PREV, SEED_CONTENT_PREV],
  // フォークの相手 (Phase 4-3)。偽 GitHub 側にも同じ中身を置いてあるので、
  // 作品ページで見たものがそのまま複製される。
  ["e2e10000000000000000000000000006", SEED_REVISION, SEED_CONTENT],
  ["e2e10000000000000000000000000007", SEED_REVISION, SEED_CONTENT],
  ["e2e10000000000000000000000000008", SEED_REVISION, SEED_ASSET_CONTENT],
  // 作者が GitHub 側で壊した作品 (#70)。**配信中の版はアセットを使わない方**で、
  // 偽 GitHub 側にだけ壊れたマニフェストの版がある。
  ["e2e10000000000000000000000000009", SEED_REVISION, SEED_CONTENT],
  // どの作品からも引けない Gist の写し (#169)。回収に消されることを見る。
  ["e2e1000000000000000000000000000a", SEED_REVISION, SEED_CONTENT],
]
  .map(
    ([gistId, revision, content]) =>
      `npx wrangler r2 object put p5stage-content/gists/${gistId}/${revision}.json --file=${content} --content-type=application/json --local --persist-to ${PERSIST_DIR}`
  )
  .join(" && ");

/**
 * アセットの実体 (ADR 0014 の配信対象)。
 *
 * キーは中身の sha256 で、`e2e/fixtures/dot.png` と `e2e/seed-content-assets.json` の
 * マニフェストが同じ値を指す。ずれていないことは `assets.spec.ts` が実ファイルから
 * 計算し直して確かめる。
 *
 * 緑の方は**旧版だけが参照する実体** (Phase 4-1)。今の版から外れた実体が過去の版で
 * そのまま配られることを、配信 URL の sha256 で確かめる。
 */
const SEED_BLOBS = [
  [
    "7c12c1f9323964065d6b659ec1fe67544707644bf1ce287b9b1c195250adfdfe",
    "dot.png",
  ],
  [
    "7d7e41d5f4c76f3e3fd8d8c0793726ed5d7d0e40d91207d94a95fd28dd1b5c91",
    "dot-green.png",
  ],
]
  .map(
    ([sha256, file]) =>
      `npx wrangler r2 object put p5stage-assets/blobs/${sha256} --file=../../e2e/fixtures/${file} --content-type=image/png --local --persist-to ${PERSIST_DIR}`
  )
  .join(" && ");

/**
 * サムネイルの実体 (Phase 4-4 / ADR 0019)。フィードの新着カード (Phase 5) に
 * 絵が出ることを確かめる。キーは (sketchId, revision) で (#445)、seed.sql の
 * `thumbnail_revision` と組。絵は 1x1 の dot.png で足りる — 見るのは
 * 「配信ホストから絵が返ること」で、絵の中身ではない。
 */
const SEED_THUMBS = ["E2EPublicSketch0"]
  .map(
    (sketchId) =>
      `npx wrangler r2 object put p5stage-content/thumbs/${sketchId}/${SEED_REVISION}.png --file=../../e2e/fixtures/dot.png --content-type=image/png --local --persist-to ${PERSIST_DIR}`
  )
  .join(" && ");

const SEED_COMMANDS = `npx wrangler d1 execute p5stage --local --persist-to ${PERSIST_DIR} --file=${SEED_SQL} && ${SEED_OBJECTS} && ${SEED_BLOBS} && ${SEED_THUMBS}`;

/**
 * ビルド成果物を E2E 用に整える (#38 / Phase 3-5b / `e2e/prepare-dev-worker.ts`)。
 *
 * `routes` — 本番のドメインが付いたままだと `wrangler dev` がそれをリクエスト URL の
 * ホストにしてしまい、OAuth の戻り先が本番のドメインになる。
 *
 * `no_bundle` — `--test-scheduled` が開く `/__scheduled` はバンドル時に差し込まれる
 * ミドルウェアなので、「バンドル済み」の印が付いたままだと Cron を起こせない。
 */
const PREPARE_WORKER =
  "node ../../e2e/prepare-dev-worker.ts dist/server/wrangler.json";

/**
 * 孤児 blob を回収するまでの猶予 (時間 — Phase 3-5b)。約 7 秒。
 *
 * 本番は 168 時間 (apps/web/wrangler.jsonc)。0 にしない理由は 2 つある。
 *
 * - **E2E は同じ利用者で並列に走る**。0 にすると、他のテストが手放した直後の実体まで
 *   同じ起動で消えてしまう
 * - 猶予そのもの (手放した直後は消えない) を実ブラウザから確かめられる
 *
 * 待ち時間は `asset-gc.spec.ts` の `GRACE_WAIT_MS` と組。
 *
 * 古い版のサムネイルの回収 (#189 / ADR 0036) も同じ長さに縮める。本番は 30 日
 * (`thumbnail-gc-plan.ts` の `THUMBNAIL_GC_GRACE_DAYS`) で、`THUMBNAIL_GC_GRACE_HOURS` は
 * **E2E のためだけの上書き** (本番の wrangler.jsonc には無い)。0 にしない理由も同じ —
 * 並列に走る `thumbnail.spec.ts` が、保存し直した直後に前の版の絵を読む。
 * 待ち時間は `thumbnail-gc.spec.ts` の `GRACE_WAIT_MS` と組。
 */
const GC_GRACE_HOURS = 0.002;

/**
 * ライブ中の作者が生存確認を送る間隔 (秒 — #205 / ADR 0037)。本番は 30 秒
 * (`lib/live/presence.ts` の `PRESENCE_PING_SECONDS`)。
 *
 * 失効のしきい値 (3 回ぶん = 6 秒) と、失効を見に起きる間隔 (2 回ぶん = 4 秒) も
 * ここから導かれる。縮めるのは、**黙った接続が失効する**ことを分単位で待たずに
 * 確かめるため (`live-presence.spec.ts`)。1 秒まで縮めないのは、並列に走る E2E で
 * 生存確認が間に合わず、生きているエディタが失効して繋ぎ直しを繰り返すのを避けるため。
 * **E2E のためだけの上書き**で、本番の wrangler.jsonc には無い。
 * 待ち時間は `live-presence.spec.ts` の `PING_SECONDS` と組。
 */
const LIVE_PRESENCE_PING_SECONDS = 2;

/**
 * 編集の回を区切る、保存の無い時間 (秒 — #679 / ADR 0108)。本番は 30 分
 * (`lib/live/presence.ts` の `EDIT_SEAL_IDLE_MINUTES`)。
 *
 * 縮めるのは、エディタを開いたまま保存が止まった作品の版が作者以外に出ることを、
 * 30 分待たずに確かめるため (`edit-session.spec.ts`)。区切りを見るのは作者がいる間の
 * alarm (上の生存確認から 4 秒ごと) なので、保存から 8〜12 秒で出る。短くしすぎると、
 * 保存の直後に「まだ出ていない」ことを確かめる間が無くなる。
 * **E2E のためだけの上書き**で、本番の wrangler.jsonc には無い。
 */
const EDIT_SEAL_IDLE_SECONDS = 8;

/**
 * Gist へ後から push する保存 (#1014) で受ける利用者。本番は空 (誰も載らない)。
 * 偽 GitHub がこの人たちの Gist だけを Git のリポジトリで持つ (`e2e/fake-github/git-repo.ts`)。
 * 並列の枠ごとに 1 人いて、並列に走るテストの間で送り手 (作者ごとの DO) を分ける (#1195)。
 */
const GIST_PUSH_USER_IDS = FAKE_PUSH_VIEWERS.map((viewer) => viewer.id).join(
  ","
);

/**
 * 同じ作者の Gist へ送る間隔 (秒 — #908 の決定 3)。本番は 1 分 (`SYNC_INTERVAL_MS`)。
 * 縮めるのは、保存した版が Gist に届くことを 1 分待たずに確かめるため (`gist-push.spec.ts`)。
 * **E2E のためだけの上書き**で、本番の wrangler.jsonc には無い。
 */
const GIST_SYNC_INTERVAL_SECONDS = 1;

/** 普段の E2E から外すタグ (下の `grepInvert`)。外す理由はそこに書く。 */
function excludedTags(): RegExp | undefined {
  const tags = [
    ...(process.env.SHOTS === "1" || process.env.PERF === "1"
      ? []
      : ["@shots", "@perf"]),
    ...(process.env.QUARANTINE === "1" ? [] : ["@quarantine"]),
  ];
  return tags.length > 0 ? new RegExp(tags.join("|")) : undefined;
}

/**
 * CI の結果を JSON でも書く置き場 (#601)。
 *
 * `retries` の再試行で通ったテスト (flaky) は、ジョブが green でも揺れている。ci.yml の e2e ジョブが
 * ここから揺れと失敗を抜き出し (`scripts/e2e-flaky-report.mjs`)、ジョブの summary と
 * artifact `e2e-flaky-<番号>` に残す。`test-results/` と `playwright-report/` は実行のたびに消されるので
 * 別の置き場にする。main で失敗分を回し直すと上書きされるので、読むのは E2E の直後。
 */
const E2E_RESULTS_JSON = "e2e-results/results.json";

/**
 * 版の合わないブラウザしか無い環境 (Claude Code のクラウド環境など。#1004) のために、
 * `PW_CHROMIUM_EXECUTABLE` で Chromium の実行ファイルを指せるようにする。
 * 未設定 (CI・手元) では何も足さず、`npx playwright install chromium` で入れたものを使う。
 */
const chromiumExecutable: { executablePath?: string } = process.env
  .PW_CHROMIUM_EXECUTABLE
  ? { executablePath: process.env.PW_CHROMIUM_EXECUTABLE }
  : {};

/** p5.js の CDN を振り向けずに確かめる spec (#787)。専用の project `p5-cdn` だけが回す。 */
const P5_CDN_SPEC = "**/p5-cdn.spec.ts";

export default defineConfig({
  testDir: "./e2e",
  // ブラウザを立てるのは `*.spec.ts` だけ。既定の testMatch は `*.test.ts` も拾うので、
  // E2E を支えるスクリプトの単体テスト (`e2e/test/**/*.test.ts` — vitest 側) まで
  // Playwright が実行してしまう。
  testMatch: "**/*.spec.ts",
  /*
   * 画面の証跡 (`@shots`) は普段の E2E から外す。
   *
   * あれは**見た目を人が見るため**に画像を吐くだけで、何も検証しない。毎回の
   * E2E に混ぜると、通ったか落ちたかを見る場所に「必ず通るもの」が並ぶ。
   * 撮るのは CI の PR (証跡として PR に載せる) と、手元で見た目を確かめたいとき
   * (`npm run shots`) だけ。
   */
  //
  // 体感の計測 (`@perf` — #18) も同じ理由で外す。数字を出すだけで何も検証せず、
  // 1 回が長い。走らせるのは手元の `npm run perf` だけ。
  //
  // 揺れの多いテスト (`@quarantine` — #601 / ADR 0104) も外す。直す間だけ付ける印で、
  // 直したかを確かめるときは `QUARANTINE=1` で戻す (docs/development.md の E2E 節)。
  grepInvert: excludedTags(),
  fullyParallel: true,
  // .only の消し忘れで CI が一部しか回らないのを防ぐ。
  forbidOnly: isCI,
  // 実行環境の起動待ちなど、環境由来の揺れだけを 1 回だけ拾い直す。
  retries: isCI ? 1 : 0,
  reporter: isCI
    ? [
        ["github"],
        ["html", { open: "never" }],
        ["json", { outputFile: E2E_RESULTS_JSON }],
      ]
    : [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: WEB_ORIGIN,
    // 別オリジンの iframe を 2 段 (ランナー → スケッチ) 挟むので、
    // 既定の 5 秒では初回の実行が間に合わないことがある。
    actionTimeout: 15_000,
    // 落ちた 1 回目は素通しし、やり直しのときだけ詳細を採る。
    trace: "on-first-retry",
    // 端末の明暗は暗に揃える。サイトは端末に従うので (ADR 0070)、Playwright の既定
    // (明) のままだと検査ごとに見る色が変わる。明の検査は emulateMedia で明に切り替える
    // (color-scheme.spec.ts)。
    colorScheme: "dark",
  },
  expect: { timeout: 15_000 },
  projects: [
    {
      name: "chromium",
      testIgnore: P5_CDN_SPEC,
      use: {
        ...devices["Desktop Chrome"],
        // **外部の名前はどれも引けなくする** (#787)。E2E のオリジンは `localhost`・`*.localhost`・
        // `127.0.0.1` だけで、外へ出る理由が無い。CDN に届かない環境と同じ条件を CI でも常に作り、
        // 外部に頼るテストが入ればどこでも同じように落ちるようにする。
        //
        // - 既定のスケッチが読む p5.js の CDN だけは、名前を偽 CDN (`e2e/fake-cdn/server.ts`) へ
        //   振り向け、npm の p5 で答える。偽 CDN の自己署名の証明書を受け入れさせる
        // - 運営用の Web Analytics (#828) は E2E でもトークンを入れて `/` と `/explore` に載るが、
        //   これでビーコンの配信元と送信先にも届かず、どのテストからも Cloudflare へ出ない。中身を
        //   確かめる `web-analytics.spec.ts` は `page.route` でテストの中で差し替える (route は
        //   名前を引く前に答えるので、この規則に関わらず届く)
        launchOptions: {
          ...chromiumExecutable,
          args: [
            `--host-resolver-rules=${[
              `MAP ${new URL(P5_CDN_URL).hostname} 127.0.0.1:${FAKE_CDN_PORT}`,
              "MAP * ~NOTFOUND",
              "EXCLUDE localhost",
              "EXCLUDE *.localhost",
              "EXCLUDE 127.0.0.1",
            ].join(", ")}`,
            "--ignore-certificate-errors",
            // 環境が `https_proxy` を持っていると、ブラウザは外への要求をそのプロキシへ送り、
            // 上の `--host-resolver-rules` の振り向けが効かない (#1004)。E2E のオリジンは
            // ローカルだけなので、プロキシを通さず直に出す。プロキシの無い環境では何も変えない
            "--proxy-server=direct://",
          ],
        },
      },
    },
    {
      // p5.js の CDN の URL と配信が生きているか (#787)。上の project とは逆に、偽 CDN への
      // 振り向けも名前解決の遮断もしない。CDN に届かないときに落ちるのはこの spec だけになる。
      name: "p5-cdn",
      testMatch: P5_CDN_SPEC,
      use: {
        ...devices["Desktop Chrome"],
        launchOptions: { ...chromiumExecutable },
      },
    },
  ],
  webServer: [
    {
      // セッションは D1 に置くので、起動前にローカルの D1 へスキーマを当てる。
      // 置き場は先に消してあるので (上の RESET_PERSIST)、手元でも CI と同じく空から全部当たる。
      // 続けて作品ページ用の種を蒔く (下の SEED_COMMANDS)。
      //
      // 管理者 (ADR 0025) はログインする偽の利用者にする。本番の値 (wrangler.jsonc) の
      // ままだと誰も `/admin` を開けず、管理者の側を確かめられない。
      //
      // OAuth の値もここで渡す。GitHub の宛先は偽 GitHub (下の webServer) へ向けるので、
      // 素性の分かるダミーで足りる。手元の .dev.vars に依存させないため。
      //
      // 閲覧数の集計 (#201 / ADR 0033) が叩く Analytics Engine の SQL API も、同じ
      // 偽サーバへ向ける (`ANALYTICS_*`)。本番ではどれも Worker の secret で、
      // 無ければ集計は何もせずに返る。ローカルの `wrangler dev` は書いた点を捨てるので、
      // 数える元は `views.spec.ts` が偽サーバへ直に置く。
      //
      // 利用規約・プライバシーポリシーの版 (#290 / ADR 0045) も **E2E のためだけに**入れる
      // (`e2e/legal.ts`)。コードの定数は文面が確定するまで null で、そのままでは同意の
      // 画面も書き込みの止め方も確かめられない。本番の wrangler.jsonc には無い。
      //
      // ビルドの後に `routes` を外す (下の STRIP_ROUTES)。付いたままだと
      // `wrangler dev` がその custom_domain をリクエスト URL のホストとして使い、
      // OAuth の `redirect_uri` が本番のドメインになって認可から戻れない。
      command: `npm run build -- --config ../../e2e/astro.config.mjs && ${PREPARE_WORKER} && ${RESET_PERSIST}npx wrangler d1 migrations apply p5stage --local --persist-to ${PERSIST_DIR} && ${SEED_COMMANDS} && npx wrangler dev --port ${WEB_PORT} --persist-to ${PERSIST_DIR} --test-scheduled --var PUBLIC_PREVIEW_ORIGIN:${PREVIEW_ORIGIN} --var 'PUBLIC_SKETCH_ORIGIN_TEMPLATE:${SKETCH_ORIGIN_TEMPLATE}' --var PUBLIC_ASSETS_ORIGIN:${ASSETS_ORIGIN} --var PUBLIC_CAST_ORIGIN:${CAST_ORIGIN} --var 'PUBLIC_CAST_RUN_ORIGIN_TEMPLATE:${CAST_RUN_ORIGIN_TEMPLATE}' --var PUBLIC_WEB_ORIGIN:${WEB_ORIGIN} --var PUBLIC_STATS_ORIGIN:${STATS_ORIGIN} --var PUBLIC_CF_WEB_ANALYTICS_TOKEN:${E2E_WEB_ANALYTICS_TOKEN} --var ASSET_GC_GRACE_HOURS:${GC_GRACE_HOURS} --var THUMBNAIL_GC_GRACE_HOURS:${GC_GRACE_HOURS} --var LIVE_PRESENCE_PING_SECONDS:${LIVE_PRESENCE_PING_SECONDS} --var EDIT_SEAL_IDLE_SECONDS:${EDIT_SEAL_IDLE_SECONDS} --var GIST_PUSH_USER_IDS:${GIST_PUSH_USER_IDS} --var GIST_SYNC_INTERVAL_SECONDS:${GIST_SYNC_INTERVAL_SECONDS} --var GITHUB_CLIENT_ID:e2e-client-id --var GITHUB_CLIENT_SECRET:e2e-client-secret --var GITHUB_TEST_ORIGIN:${FAKE_GITHUB_ORIGIN} --var ADMIN_GITHUB_IDS:${FAKE_VIEWER.id} --var ANALYTICS_ACCOUNT_ID:${FAKE_ACCOUNT_ID} --var ANALYTICS_API_TOKEN:${FAKE_ANALYTICS_TOKEN} --var ANALYTICS_TEST_ORIGIN:${FAKE_GITHUB_ORIGIN} --var TERMS_VERSION:${E2E_TERMS_VERSION} --var PRIVACY_VERSION:${E2E_PRIVACY_VERSION} --inspector-port ${WEB_INSPECTOR_PORT}`,
      cwd: appDir("web"),
      url: `${WEB_ORIGIN}/edit`,
      reuseExistingServer: !isCI && !classroom,
      timeout: SERVER_TIMEOUT_MS,
      env: { WRANGLER_SEND_METRICS: "false" },
      // 既定 (ignore) だとサーバが落ちた理由が握り潰され、Playwright 側には
      // 接続拒否しか残らない。原因を追える形で出す。
      stdout: "pipe",
      stderr: "pipe",
    },
    {
      // 既定では `wrangler dev` が URL のホスト名を最初のルートに書き換えて Worker に渡し、実行
      // オリジンの種類 (`s-`・`c-`) ごとに埋め込める親を分ける判定に届かない。書き換えを止め、
      // オリジンも全部渡して、本番と同じ判定を通す (#1213)。
      command: `npm run build:client && npx wrangler dev --port ${PREVIEW_PORT} --persist-to ${PERSIST_DIR} --infer-origin-from-routes=false --var PUBLIC_WEB_ORIGIN:${WEB_ORIGIN} --var PUBLIC_PREVIEW_ORIGIN:${PREVIEW_ORIGIN} --var 'PUBLIC_SKETCH_ORIGIN_TEMPLATE:${SKETCH_ORIGIN_TEMPLATE}' --var PUBLIC_CAST_ORIGIN:${CAST_ORIGIN} --var 'PUBLIC_CAST_RUN_ORIGIN_TEMPLATE:${CAST_RUN_ORIGIN_TEMPLATE}' --inspector-port ${PREVIEW_INSPECTOR_PORT}`,
      cwd: appDir("preview"),
      url: `${PREVIEW_ORIGIN}/runner/`,
      reuseExistingServer: !isCI && !classroom,
      timeout: SERVER_TIMEOUT_MS,
      env: { WRANGLER_SEND_METRICS: "false" },
      stdout: "pipe",
      stderr: "pipe",
    },
    {
      // 研究用の統計の受け口 (#825 / ADR 0126)。作品ページが送る本文を本物の受け口に受けさせ、
      // 本体のオリジンからの送信が 204 で受かることまで見る (`research-stats.spec.ts`)。
      // 数えるところまで通すために `STATS_ACCEPTING` を **E2E のためだけに** "true" にする
      // (本番の wrangler.jsonc は "false")。起動の確認は TCP で足りる (この口は GET に 405 を返す)。
      command: `${RESET_PERSIST}npx wrangler d1 migrations apply p5stage-stats --local --persist-to ${PERSIST_DIR} && npx wrangler dev --port ${STATS_PORT} --persist-to ${PERSIST_DIR} --var PUBLIC_WEB_ORIGIN:${WEB_ORIGIN} --var STATS_ACCEPTING:true --inspector-port ${STATS_INSPECTOR_PORT}`,
      cwd: appDir("stats"),
      port: STATS_PORT,
      reuseExistingServer: !isCI && !classroom,
      timeout: SERVER_TIMEOUT_MS,
      env: { WRANGLER_SEND_METRICS: "false" },
      stdout: "pipe",
      stderr: "pipe",
    },
    {
      // 既定のスケッチが読む p5.js の CDN の代わりに答えるサーバ (#787)。素の node で立てる。
      // 起動の確認は TCP で足りる (HTTPS で、知らないパスには 404 を返す)。
      command: `node e2e/fake-cdn/server.ts ${FAKE_CDN_PORT}`,
      port: FAKE_CDN_PORT,
      reuseExistingServer: !isCI && !classroom,
      timeout: SERVER_TIMEOUT_MS,
      // 知らないパスを叩かれたことに気付けるよう、出力を捨てない。
      stdout: "pipe",
      stderr: "pipe",
    },
    {
      // GitHub の代わりに答えるサーバ (ADR 0013)。ビルドが要らないので素の node で立てる。
      // 起動の確認は TCP で足りる (この口は認証を通さない要求に 2xx を返さない)。
      command: `node e2e/fake-github/server.ts ${FAKE_GITHUB_PORT}`,
      port: FAKE_GITHUB_PORT,
      reuseExistingServer: !isCI && !classroom,
      timeout: SERVER_TIMEOUT_MS,
      // 未対応の口を叩かれたことに気付けるよう、出力を捨てない。
      stdout: "pipe",
      stderr: "pipe",
    },
  ],
});
