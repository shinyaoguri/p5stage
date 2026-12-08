/**
 * 立ったまま残ったライブのフラグの回収 (#205 / ADR 0037)。日次の Cron から走る。
 *
 * フラグ (`sketches.live_since`) を下ろすのは普段は Durable Object 自身 — 作者の接続が
 * 閉じたとき、または alarm が失効を見つけたとき。alarm は DO のストレージに残るので、
 * デプロイで DO が入れ替わっても鳴る。**ここが回収するのは、その alarm ごと失われた
 * 場合** (ストレージの不調・DO の作り直し) だけで、起きないはずのことに対する最後の網。
 * 網が無いと、誰もいない作品が「いま作っています」に出続け、直す手段が無い。
 *
 * やることは、フラグが立っている作品の DO に**突き合わせを 1 回頼む**だけ。作者が
 * 本当にいれば何も変わらず (alarm が無ければ掛け直される)、いなければフラグが下りる。
 * 判断は DO が持つので、長くライブが続いている作品を時間で切ることはしない。
 *
 * 起こす DO はフラグが立っている作品の数だけ (全作品ではない)。
 */

import { env } from "cloudflare:workers";

import { listLiveSketchIds } from "./presence-store";

/**
 * 1 回の起動で見る作品の数。
 *
 * 1 件ごとに DO を 1 回起こす (request 1 つ + D1 の読み取り 1 回)。同時にライブ中の
 * 作品がこれを超える規模なら、立ってから長い順に見るので、古い取り残しから回収される。
 */
export const LIVE_SWEEP_LIMIT = 50;

/**
 * フラグが立っている作品を突き合わせ直す。**失敗を外へ波及させない。**
 *
 * Cron は他のジョブ (回収・バックフィル) と同じ起動で走る。ここの失敗でそれらを
 * 止めない — 回収が 1 日遅れても、次の起動がもう一度見る。
 */
export async function sweepLiveLeftovers(): Promise<void> {
  let checked = 0;
  let failed = 0;
  try {
    const ids = await listLiveSketchIds(env.DB, LIVE_SWEEP_LIMIT);
    const channel = env.SKETCH_CHANNEL;
    for (const id of ids) {
      try {
        await channel.get(channel.idFromName(id)).reconcile();
        checked += 1;
      } catch (error) {
        // 1 件の失敗で残りを止めない。
        failed += 1;
        console.error("ライブのフラグを突き合わせ直せませんでした", id, error);
      }
    }
  } catch (error) {
    console.error("ライブのフラグの後始末を始められませんでした", error);
    return;
  }
  if (checked > 0 || failed > 0) {
    console.log(`live-sweep ${JSON.stringify({ checked, failed })}`);
  }
}
