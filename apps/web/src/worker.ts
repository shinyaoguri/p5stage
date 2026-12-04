/**
 * Worker のエントリ。
 *
 * Astro (`@astrojs/cloudflare`) が用意するサーバエントリを包むだけの層。要求の処理は
 * まるごと委譲し、ここが足すのは **Astro が持てないハンドラ** — 定期実行 (`scheduled`)
 * だけ。Cron は HTTP の経路を持たないので、アダプタの生成物には現れない。
 *
 * Phase 4 の Durable Objects もここに載る (wrangler.jsonc が「Phase 4 で差し替える」と
 * 書いていた分の前倒し)。
 */

import astroEntry from "@astrojs/cloudflare/entrypoints/server";
import { env } from "cloudflare:workers";

import { recordDailyStats } from "./lib/admin/store";
import { runAssetGc } from "./lib/assets/gc";
import { sweepLiveLeftovers } from "./lib/live/sweep";
import { runOrphanGistGc } from "./lib/sketches/orphan-gists";
import { sweepDeletedSketches } from "./lib/sketches/purge";
import { runRevisionBackfill } from "./lib/sketches/revision-backfill";
import { runThumbnailGc } from "./lib/sketches/thumbnail-gc";
import { refreshTrendingScores } from "./lib/sketches/trending-store";
import { runViewFold } from "./lib/sketches/view-fold";

/**
 * 同期チャネル (Phase 4-2 / ADR 0017)。
 *
 * Durable Object のクラスは**エントリから export されていないと**バインディングから
 * 解決できない。実装は `lib/live/channel.ts` にあり、ここは載せる場所。
 */
export { SketchChannel } from "./lib/live/channel";

export default {
  fetch: astroEntry.fetch,

  /**
   * 定期実行。今のところ 9 つ。
   *
   * `waitUntil` に預けず待つのは、Cron の実行時間そのものがこの仕事の長さでよいため。
   * 途中で切れても次の起動が続きから拾う (進捗はどちらも D1 に持つ)。
   *
   * 0. 管理画面の日次スナップショット (#166 / ADR 0025)
   * 1. 削除した作品の R2 の消し残し (#165 / ADR 0026)
   * 2. 孤児 blob の回収 (Phase 3-5b)
   * 3. リビジョン台帳のバックフィル (Phase 4-1)
   * 4. どの作品からも引けなくなった Gist の写しの回収 (#169 / ADR 0027)
   * 5. 生きている作品の、古い版のサムネイルの回収 (#189 / ADR 0036)
   * 6. 閲覧数の集計 (#201 / ADR 0033)
   * 7. 立ったまま残った配信中の印の拾い直し (#205 / ADR 0037)
   * 8. 人気順のスコアの計算 (#201 / ADR 0033 の決定 5)
   *
   * **0 を先に置く。** D1 の集計数本で終わる軽い仕事で、R2 を舐める 1〜3 の持ち時間に
   * 押し出されないようにするため。数えるのは回収の前の状態になるが、日次の推移を
   * 見るには前後どちらでも変わらない。
   *
   * **6 は 0 の次、回収より先に走らせる** (ADR 0033 の「影響」)。Analytics Engine の
   * SQL API を日数ぶん叩いて D1 へ書くだけの軽い仕事で、回収の持ち時間に押し出されると
   * 作者に見せる数がまる 1 日遅れる。SQL API の設定 (secret) が無ければ何もせずに返る。
   * 進捗は `gc_state` に持ち、同じ日を畳み直しても数は二重にならない (`view-fold.ts`)。
   *
   * **1 は 3 より先に通す。** 消し残した写しがあると、3 のバックフィルが R2 を舐めて、
   * 消したはずの台帳の行を拾い直す。1 で消えたアセット参照は 2 が拾う。
   *
   * **参照台帳のバックフィルが済むまで 3 は走らせない。** どちらも R2 の `gists/` を
   * 舐めるので、同じ起動で二重に走らせると持ち時間を分け合って両方の進みが遅くなる。
   * 回収の方が急ぐ (実体が消えずに溜まる) ので先に通す。済んだ後の起動では 2 は
   * 状態を 1 つ読むだけで返る。
   *
   * **4 は 3 が済むまで走らせない。** 孤児は台帳 (`gist_revisions`) から見つけるので、
   * 埋め終える前は R2 にあって台帳に無い写しが見えない。4 で消えたアセット参照は、
   * 次の起動の 2 が拾う。
   *
   * **5 は 2〜4 の進み具合を待たず、最後に走らせる。** 見るのは今の 1 枚
   * (`thumbnail_revision`) と R2 の `thumbs/` だけで、バックフィルが埋めている台帳に
   * 依らない (サムネイルは 4-4 から。台帳に無い版に絵は無い)。最後に置くのは急がない
   * ため — 猶予が 30 日あり、持ち時間が足りなければ真っ先に次の起動へ回ってよい。
   *
   * **7 は 6 のすぐ後に通す。** 印が立っている数件の Durable Object に声を掛けるだけの
   * 軽い仕事で、R2 を舐める 1〜5 に押し出されないようにするため。失敗は中で握る。
   *
   * **8 は 6 の後、回収より先に通す** (ADR 0033 の「影響」)。6 が畳んだばかりの閲覧数で
   * 計算するため 6 より後で、D1 を 1 周読んで変わった分だけ書く軽い仕事なので、回収の
   * 持ち時間に押し出されないよう 1〜5 より前に置く。7 との間に順序の縛りは無いので、
   * 7 の「6 のすぐ後」を崩さないよう 7 の次にする。失敗は 6 と同じく外へ漏らさない。
   */
  async scheduled() {
    // 記録が書けなくても回収は止めない。回収が遅れると実体が溜まり続けるが、
    // 記録が 1 日欠けても推移の表に穴が開くだけ (migration が未適用のまま
    // デプロイされた場合などに起きる — ci.yml の D1 適用は失敗を警告に留める)。
    try {
      await recordDailyStats(env.DB, Date.now());
    } catch (error) {
      console.error("日次スナップショットを書けませんでした", error);
    }
    // 閲覧数の集計も、自分の失敗を外へ漏らさない。数が 1 日遅れるだけで、次の起動が
    // 同じ日をやり直す。後ろの回収はどれも投げうるので、その前に済ませておく (#216)。
    try {
      await runViewFold(Date.now());
    } catch (error) {
      console.error("閲覧数を畳めませんでした", error);
    }
    await sweepLiveLeftovers();
    // 人気順のスコアも、自分の失敗を外へ漏らさない。並びが 1 日古いままになるだけで、
    // 次の起動が今の数から計算し直す。
    try {
      const report = await refreshTrendingScores(env.DB, Date.now());
      console.log(`trending ${JSON.stringify(report)}`);
    } catch (error) {
      console.error("人気順のスコアを計算できませんでした", error);
    }
    await sweepDeletedSketches();
    const report = await runAssetGc(Date.now());
    if (report.backfillDone) {
      const revisions = await runRevisionBackfill();
      if (revisions.done) await runOrphanGistGc(Date.now());
    }
    await runThumbnailGc(Date.now());
  },
} satisfies ExportedHandler<Env>;
