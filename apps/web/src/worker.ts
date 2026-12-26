/**
 * Worker のエントリ。
 *
 * Astro に委譲する前に環境とホストを照合する (#1146)。Dev と開放前の Beta では
 * 開発者かどうかも見る (#1189)。
 * HTTP を通らない定期実行 (`scheduled`) では別に環境を確認する。
 *
 * Phase 4 の Durable Objects もここに載る (wrangler.jsonc が「Phase 4 で差し替える」と
 * 書いていた分の前倒し)。
 */

import { checkOrigins } from "@p5stage/shared";
import astroEntry from "@astrojs/cloudflare/entrypoints/server";
import { env } from "cloudflare:workers";

import { recordDailyStats } from "./lib/admin/store";
import { runAssetGc } from "./lib/assets/gc";
import { runDailyJobs } from "./lib/cron/daily";
import { blockUnreleasedRequest } from "./lib/http/environment";
import { serveLocalized } from "./lib/i18n/routing";
import { englishOffered } from "./lib/release/access";
import { devGate, markDevResponse } from "./lib/release/dev-gate";
import { sweepLiveFrames } from "./lib/live/live-frame-store";
import { sweepLiveLeftovers } from "./lib/live/sweep";
import { purgeResolvedReports } from "./lib/moderation/retention";
import { purgeExpiredSessions } from "./lib/session/retention";
import { runOrphanGistGc } from "./lib/sketches/orphan-gists";
import { wakeStalledSyncs } from "./lib/sketches/gist-sync-queue";
import { runRevisionRetention } from "./lib/sketches/revision-retention";
import { sweepDeletedSketches } from "./lib/sketches/purge";
import { sweepIdleEdits } from "./lib/sketches/seal-sweep";
import { runListingHoldBackfill } from "./lib/sketches/listing-hold-backfill";
import { runRevisionBackfill } from "./lib/sketches/revision-backfill";
import { runThumbnailGc } from "./lib/sketches/thumbnail-gc";
import { runThumbnailRetirements } from "./lib/sketches/thumbnail-retirements";
import { runViewFold } from "./lib/sketches/view-fold";

/**
 * 同期チャネル (Phase 4-2 / ADR 0017)。
 *
 * Durable Object のクラスは**エントリから export されていないと**バインディングから
 * 解決できない。実装は `lib/live/channel.ts` にあり、ここは載せる場所。
 */
export { SketchChannel } from "./lib/live/channel";

/** 作者ごとに Gist への同期を起こす時計 (#982 / ADR 0153)。 */
export { GistSyncQueue } from "./lib/sketches/gist-sync-queue";

export default {
  async fetch(request, bindings, ctx) {
    const values = bindings as unknown as Record<string, unknown>;
    const refused =
      blockUnreleasedRequest(request, values) ??
      (await devGate(request, values));
    if (refused) return refused;
    return markDevResponse(
      request,
      await serveLocalized(request, englishOffered(request), (localized) =>
        astroEntry.fetch(localized, bindings, ctx)
      ),
      values
    );
  },

  /**
   * 定期実行。今のところ 16 個 (5 は 5a と 5b の 2 つ)。
   *
   * **どのジョブも、投げても後ろを止めない** (#216)。ジョブごとに失敗を捕捉してログに
   * 残し、次へ進む (`lib/cron/daily.ts`)。下の順序の縛り (3 は 2 の、4 は 3 の後) は
   * 残し、前段が投げた起動では「済んでいない」と読んで後段を走らせない。
   *
   * `waitUntil` に預けず待つのは、Cron の実行時間そのものがこのジョブの長さでよいため。
   * 途中で切れても次の起動が続きから再開する (進捗はどちらも D1 に持つ)。
   *
   * 0. 管理画面の日次スナップショット (#166 / ADR 0025)
   * 1. 削除した作品の R2 の消し残し (#165 / ADR 0026)
   * 2. 孤児 blob の回収 (Phase 3-5b)
   * 3. リビジョン台帳のバックフィル (Phase 4-1)
   * 4. どの作品からも引けなくなった Gist のコピーの回収 (#169 / ADR 0027)
   * 5. 生きている作品の、古い版のサムネイルの回収 (#189 / ADR 0036)。差し替えの予定表
   *    (#800 / ADR 0134) を読む回収 (5a) と、予定表より前に溜まった分の総当たり (5b)
   * 6. 閲覧数の集計 (#201 / ADR 0033)
   * 7. 立ったまま残ったライブのフラグの後始末 (#205 / ADR 0037)
   * 9. 一覧に載せない理由の埋め戻し (#552 / ADR 0084)
   * 10. 区切り損ねた編集の回の区切り (#679 / ADR 0108)
   * 11. 最新 N 版と止めた版の外にある古い版のコピーの片付け (#700 / ADR 0109)
   * 12. 片付けてから 90 日たった通報の回収 (#899 / ADR 0138)
   * 13. 消し損ねた作業中だけの画像の回収 (#919 / ADR 0144)
   * 14. Gist へ送られずに残った版のある作者の DO を起こす (#982 / ADR 0153)
   * 15. 期限の切れたセッションの回収 (#1284)
   *
   * **0 を先に置く。** D1 の集計数本で終わる軽いジョブで、R2 を走査する 1〜3 の
   * 持ち時間に押し出されないようにするため。数えるのは回収の前の状態になるが、日次の
   * 推移を見るには前後どちらでも変わらない。
   *
   * **6 は 0 の次、回収より先に走らせる** (ADR 0033 の「影響」)。Analytics Engine の
   * SQL API を日数ぶん叩いて D1 へ書くだけの軽いジョブで、回収の持ち時間に押し出されると
   * 作者に見せる数がまる 1 日遅れる。SQL API の設定 (secret) が無ければ何もせずに返る。
   * 進捗は `gc_state` に持ち、同じ日を集計し直しても数は二重にならない (`view-fold.ts`)。
   *
   * **1 は 3 より先に通す。** 消し残したコピーがあると、3 のバックフィルが R2 を走査
   * して見つけ直し、消したはずの台帳の行を戻してしまう。1 で消えたアセット参照は
   * 2 が回収する。
   *
   * **参照台帳のバックフィルが済むまで 3 は走らせない。** どちらも R2 の `gists/` を
   * 走査するので、同じ起動で二重に走らせると持ち時間を分け合って両方の進みが遅くなる。
   * 回収の方が急ぐ (実体が消えずに溜まる) ので先に通す。済んだ後の起動では 2 は
   * 状態を 1 つ読むだけで返る。
   *
   * **11 は 3 が済むまで走らせず、4 の次に通す。** 参照台帳 (2) とリビジョン台帳 (3) の
   * バックフィルが埋める前のコピーを消すと、そのアセットの参照を `gist_blobs` へ写せない。
   * 片付けで消えた版のアセット参照は `gist_blobs` が守り続ける (ADR 0109 決定 4)。
   *
   * **4 は 3 が済むまで走らせない。** 孤児は台帳 (`gist_revisions`) から見つけるので、
   * 埋め終える前は R2 にあって台帳に無いコピーが見えない。4 で消えたアセット参照は、
   * 次の起動の 2 が回収する。
   *
   * **5a は 5b の直前に通す。** 予定表の期限の来た行を読むだけの軽いジョブ (D1 20 クエリまで)。
   * 区切り (10) が顔のサムネイルを進めた後に照合する。5b は予定表より前に溜まった画像のための
   * もので、一巡したら外す。
   *
   * **5 は 2〜4 の進み具合を待たず、最後に走らせる。** 見るのは今の 1 枚
   * (`thumbnail_revision`) と R2 の `thumbs/` だけで、バックフィルが埋めている台帳に
   * 依らない (サムネイルは 4-4 から。台帳に無い版にサムネイルは無い)。最後に置くのは
   * 急がないため — 猶予が 30 日あり、持ち時間が足りなければ真っ先に次の起動へ回って
   * よい。
   *
   * **7 は 6 のすぐ後に通す。** フラグが立っている数件の Durable Object に声を掛ける
   * だけの軽いジョブで、R2 を走査する 1〜5 に押し出されないようにするため。失敗は中で
   * 捕捉する。
   *
   * **12 は 10 の次、1 より先に通す。** D1 の DELETE 数本 (5 クエリまで) だけの軽いジョブで、
   * R2 を走査する 1〜5 の持ち時間に押し出されないようにするため。どの台帳にも依らない。
   *
   * **10 は 7 のすぐ後、5 より先に通す。** 7 が起こした DO は作者がいなければそこで
   * 編集の回を区切るので、その後に残った分だけを区切る。5 より先なのは、区切りが顔の
   * サムネイル (`published_thumbnail_revision`) を進めた後で残す版を数えるため。
   * D1 の UPDATE 数本と、区切った作品の DO への知らせだけの軽いジョブ。
   *
   * **13 は 10 の次に通す。** 7 が起こした DO は、作業が終わっていれば自分の画像を消す。その後に
   * 期限を過ぎて残ったものだけを、R2 の一覧 (ふつう 1 回) から消す。D1 は引かない。
   *
   * **14 は 13 の次に通す。** D1 のクエリ 1 つと、残っていた作者の DO への知らせだけの軽い
   * ジョブ。送るのは DO の側で、ここでは待たない。ふつうは 0 件。
   *
   * **15 は 14 の次に通す。** 12 と同じく D1 の DELETE 数本 (5 クエリまで) だけの軽いジョブで、
   * どの台帳にも依らない。
   *
   * (8 の人気順のスコアの計算は、人気順ごと取り除いた — ADR 0051)
   *
   * **9 は最後に、ほかのジョブの進み具合を待たずに走らせる。** 見るのは今の版と派生した
   * 時点の親の版のコピーだけで、バックフィルが埋めている台帳に依らない。急がない (載る
   * べきでない作品が数日残るだけ) ので、持ち時間が足りなければ次の起動へ回ってよい。
   * 一度見終えたら状態を 1 つ読むだけで返る。
   */
  async scheduled() {
    const environment = checkOrigins(
      env as unknown as Record<string, unknown>,
      "web"
    );
    if (environment !== "production" && environment !== "local") return;
    // ジョブごとに失敗を捕捉し、前のジョブの不調で後ろを止めない (#216、
    // `lib/cron/daily.ts`)。記録 (0)・集計 (6) が書けなくても回収は止めない。
    // 回収が遅れると実体が溜まり続けるが、記録が 1 日欠けても推移の表に穴が開く
    // だけ (migration が未適用のままデプロイされた場合などに起きる — ci.yml の D1
    // 適用は失敗を警告に留める)。閲覧数も 1 日遅れるだけで、次の起動がやり直す。
    await runDailyJobs({
      recordDailyStats: () => recordDailyStats(env.DB, Date.now()),
      foldViews: () => runViewFold(Date.now()),
      sweepLiveLeftovers: () => sweepLiveLeftovers(),
      sealIdleEdits: () => sweepIdleEdits(Date.now()),
      sweepLiveFrames: () => sweepLiveFrames(env.CONTENT, Date.now()),
      wakeStalledSyncs: () => wakeStalledSyncs(Date.now()),
      purgeExpiredSessions: () => purgeExpiredSessions(env.DB, Date.now()),
      purgeResolvedReports: () => purgeResolvedReports(env.DB, Date.now()),
      sweepDeletedSketches: () => sweepDeletedSketches(),
      runAssetGc: () => runAssetGc(Date.now()),
      runRevisionBackfill: () => runRevisionBackfill(),
      runOrphanGistGc: () => runOrphanGistGc(Date.now()),
      runRevisionRetention: () => runRevisionRetention(Date.now()),
      runThumbnailRetirements: () => runThumbnailRetirements(Date.now()),
      runThumbnailGc: () => runThumbnailGc(Date.now()),
      runListingHoldBackfill: () => runListingHoldBackfill(Date.now()),
    });
  },
} satisfies ExportedHandler<Env>;
