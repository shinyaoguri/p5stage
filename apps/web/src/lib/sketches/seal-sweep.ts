/**
 * 区切り損ねた編集の回の回収 (#679 / ADR 0108)。日次の Cron から走る。
 *
 * 編集の回を区切るのは普段は Durable Object — 作者の接続が切れたとき、または作者がいる
 * 間の alarm が 30 分保存の無いことを見つけたとき。ここが区切るのは、その DO が区切れ
 * なかった分 (D1 への書き込みが落ちた・作者の接続が張れないまま保存した・この仕組みより
 * 前に始まっていた編集の回) だけで、起きにくいことに対する網。網が無いと、作者が
 * 2 度と開かない作品の最後の保存が、作者以外にいつまでも見えない。
 */

import { env } from "cloudflare:workers";

import { editSealIdleMs } from "../live/presence";

import { wakeGistSync } from "./gist-sync-queue";
import { sealIdleEdits } from "./seal";

/**
 * 1 回の UPDATE で区切る作品の数。区切った作品ごとに DO を 1 回起こして閲覧者へ顔の版を
 * 流すので、その回数の上限でもある。残りは同じ起動の次の束で区切る。
 */
export const EDIT_SEAL_SWEEP_BATCH = 50;

/** 1 回の起動で回す束の上限 (取りこぼしは翌日へ回る)。 */
export const EDIT_SEAL_SWEEP_MAX_BATCHES = 20;

/**
 * 30 分保存の無い編集の回を区切る。区切った件数を返す。
 *
 * 閲覧者への知らせ (DO の `publish`) は待つが、失敗は無視する — 届かなかった閲覧者は
 * 次の再接続で顔の版を引き直して追いつく (`/api/sketches/:id/head`)。
 */
export async function sweepIdleEdits(now: number): Promise<number> {
  const values = env as unknown as Record<string, string | undefined>;
  const cutoff = now - editSealIdleMs(values.EDIT_SEAL_IDLE_SECONDS);
  const channel = env.SKETCH_CHANNEL;
  let sealed = 0;
  let deferred = 0;
  for (let batch = 0; batch < EDIT_SEAL_SWEEP_MAX_BATCHES; batch += 1) {
    const result = await sealIdleEdits(
      env.DB,
      cutoff,
      now,
      EDIT_SEAL_SWEEP_BATCH
    );
    sealed += result.sealed.length;
    deferred += result.deferredUsers.length;
    for (const row of result.sealed) {
      try {
        await channel
          .get(channel.idFromName(row.id))
          .publish(row.revision, true);
      } catch {
        // 上記のとおり、届かないことは区切りの失敗ではない。
      }
    }
    // 作者の最新がまだ Gist に無い作品は、届いたら区切る予約にした (#1017)。送り手を急ぎで
    // 起こす。起こせなくても予約は残り、滞留の網 (`wakeStalledSyncs`) が起こす。
    for (const userId of new Set(result.deferredUsers)) {
      try {
        await wakeGistSync(userId, true);
      } catch (error) {
        console.error("Gist への同期を起こせませんでした", userId, error);
      }
    }
    if (
      result.sealed.length < EDIT_SEAL_SWEEP_BATCH &&
      result.deferredUsers.length < EDIT_SEAL_SWEEP_BATCH
    ) {
      break;
    }
  }
  if (sealed > 0 || deferred > 0) {
    console.log(`edit-seal ${JSON.stringify({ sealed, deferred })}`);
  }
  return sealed;
}
