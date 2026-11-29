/**
 * 削除した作品の R2 を片付ける (#165 / ADR 0026)。
 *
 * 消すのは作品の Gist の下にある 2 種類 — リビジョンの写し (`gists/<gistId>/`) と
 * サムネイル (`thumbs/<gistId>/`)。どちらも同じ `CONTENT` バケットにある。
 *
 * 写しを残すと、リビジョン台帳のバックフィル (`revision-backfill.ts`) が R2 を舐めて
 * 消したはずの台帳の行を拾い直す。サムネイルの配信 (`/t/<gistId>/...`) は D1 を
 * 引かないので、残っている間は誰にでも出る。
 */

import { env } from "cloudflare:workers";

import { REVISION_KEY_PREFIX } from "./revision-store";
import { listUnpurgedDeletions, markContentPurged } from "./store";
import { THUMBNAIL_KEY_PREFIX } from "./thumbnail";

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
 * Gist の下にある R2 を全部消す (写しとサムネイル)。失敗したら投げる。
 *
 * 削除した作品 (ここ) と、どの作品からも引けなくなった Gist の回収
 * (`orphan-gists.ts` — #169) の 2 か所が使う。
 */
export async function deleteGistContent(gistId: string): Promise<void> {
  await deletePrefix(env.CONTENT, `${REVISION_KEY_PREFIX}${gistId}/`);
  await deletePrefix(env.CONTENT, `${THUMBNAIL_KEY_PREFIX}${gistId}/`);
}

/**
 * 作品の R2 を消し、済んだ印を立てる。失敗したら投げる (印は立たず、Cron が拾い直す)。
 *
 * Gist が一度も付かなかった作品 (`gistId` が null) には消すものが無い。凍結した作品
 * しか消せないので実際には来ないが、印だけは立てて拾い直しの対象から外す。
 */
export async function purgeSketchContent(
  sketchId: string,
  gistId: string | null
): Promise<void> {
  if (gistId !== null) await deleteGistContent(gistId);
  await markContentPurged(env.DB, sketchId, Date.now());
}

/** 1 回の起動で拾い直す墓石の数。消し残しはふつう起きないので小さくてよい。 */
const SWEEP_LIMIT = 20;

/**
 * 削除の要求の中で消し切れなかった R2 を拾い直す (Cron)。
 *
 * 1 件の失敗で残りを止めない。次の起動がまた拾う。
 */
export async function sweepDeletedSketches(): Promise<void> {
  const pending = await listUnpurgedDeletions(env.DB, SWEEP_LIMIT);
  for (const sketch of pending) {
    try {
      await purgeSketchContent(sketch.id, sketch.gistId);
    } catch {
      // 次の起動で拾い直す。
    }
  }
}
