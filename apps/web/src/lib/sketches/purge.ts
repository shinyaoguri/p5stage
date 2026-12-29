/**
 * 削除した作品の R2 を片付ける (#165 / ADR 0026)。
 *
 * 消すのは 4 種類 — Gist の下にあるリビジョンのコピー (`gists/<gistId>/`) と、
 * 作品の下にあるサムネイル (`thumbs/<sketchId>/` — 鍵の主体は作品 #445)、作業中だけの画像
 * (`live-frames/<sketchId>` — #919)、編集の回ごとの静止画 (`stills/<sketchId>/`。撮るのは
 * やめたが、それまでの分が残っている — ADR 1553)。
 * どれも同じ `CONTENT` バケットにある。
 *
 * コピーを残すと、リビジョン台帳のバックフィル (`revision-backfill.ts`) が R2 を走査して
 * 見つけ直し、消したはずの台帳の行を戻してしまう。サムネイルの配信
 * (`/t/<sketchId>/...`) は D1 を引かないので、残っている間は誰にでも出る。
 */

import { invalidateFiles } from "../http/read-cache";
import { env } from "cloudflare:workers";

import { deleteLiveFrame } from "../live/live-frame-store";

import { REVISION_KEY_PREFIX } from "./revision-store";
import { listUnpurgedDeletions, markContentPurged } from "./store";
import { thumbnailPrefix } from "./thumbnail";

/** 編集の回ごとの静止画の前置き。もう書かない (ADR 1553)。 */
const STILL_KEY_PREFIX = "stills/";

/** 前置きの下を全部消す。R2 の `delete` は 1 回に 1000 件まで受ける。 */
async function deletePrefix(bucket: R2Bucket, prefix: string): Promise<void> {
  let cursor: string | undefined;
  do {
    const listed = await bucket.list({ prefix, cursor, limit: 1000 });
    const keys = listed.objects.map((object) => object.key);
    if (keys.length > 0) await bucket.delete(keys);
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor !== undefined);
}

/**
 * Gist の下にある R2 (リビジョンのコピー) を全部消す。失敗したら投げる。
 *
 * 削除した作品 (ここ) と、どの作品からも引けなくなった Gist の回収
 * (`orphan-gists.ts` — #169) の 2 か所が使う。サムネイルは作品の下にあるので
 * ここでは消さない (`purgeSketchContent` が消す)。
 */
export async function deleteGistContent(gistId: string): Promise<void> {
  await deletePrefix(env.CONTENT, `${REVISION_KEY_PREFIX}${gistId}/`);
}

/**
 * 作品の R2 を消し、済んだフラグを立てる。失敗したら投げる (フラグは立たず、Cron が
 * 再処理する)。
 *
 * Gist が一度も付かなかった作品 (`gistId` が null) にはリビジョンのコピーが無い。
 * サムネイルは作品の下にあるので、Gist の有無に関わらず消す。
 */
export async function purgeSketchContent(
  sketchId: string,
  gistId: string | null
): Promise<void> {
  if (gistId !== null) await deleteGistContent(gistId);
  await deletePrefix(env.CONTENT, thumbnailPrefix(sketchId));
  await deleteLiveFrame(env.CONTENT, sketchId);
  // 表の行は `deleteSketch` が消した。
  await deletePrefix(env.CONTENT, `${STILL_KEY_PREFIX}${sketchId}/`);
  await invalidateFiles();
  await markContentPurged(env.DB, sketchId, Date.now());
}

/** 1 回の起動で再処理する tombstone の数。消し残しはふつう起きないので小さくてよい。 */
export const DELETED_SKETCH_SWEEP_LIMIT = 20;

/**
 * 1 回の起動の結果。ほかの日次ジョブと同じく 1 行のログに残し、運営が滞留を見分ける
 * 材料にする (#710 / `docs/operations.md` の「日次 Cron」)。
 */
export interface DeletedSketchSweepReport {
  /** 引いた消し残しの数。 */
  readonly pending: number;
  /** 消し切れた数。 */
  readonly purged: number;
  /** 失敗して次の起動へ回した数。 */
  readonly failed: number;
  /** 上限まで引いたか。続く日が多ければ、消し残しが 1 起動の上限を上回って溜まっている。 */
  readonly limited: boolean;
}

/**
 * 引いた消し残しを 1 件ずつ消す。1 件の失敗で残りを止めない (次の起動がまた引く)。
 */
export async function purgePendingDeletions(
  pending: readonly { readonly id: string; readonly gistId: string | null }[],
  purge: (sketchId: string, gistId: string | null) => Promise<void>,
  limit: number
): Promise<DeletedSketchSweepReport> {
  let purged = 0;
  let failed = 0;
  for (const sketch of pending) {
    try {
      await purge(sketch.id, sketch.gistId);
      purged += 1;
    } catch {
      failed += 1;
    }
  }
  return {
    pending: pending.length,
    purged,
    failed,
    limited: pending.length >= limit,
  };
}

/**
 * 削除の要求の中で消し切れなかった R2 を後から消す (Cron)。
 *
 * 0 件の日も結果を残す — 上限に張り付いていないことも、見張る側には要る。
 */
export async function sweepDeletedSketches(): Promise<DeletedSketchSweepReport> {
  const pending = await listUnpurgedDeletions(
    env.DB,
    DELETED_SKETCH_SWEEP_LIMIT
  );
  const report = await purgePendingDeletions(
    pending,
    purgeSketchContent,
    DELETED_SKETCH_SWEEP_LIMIT
  );
  console.log(`deleted-sketches ${JSON.stringify(report)}`);
  return report;
}
