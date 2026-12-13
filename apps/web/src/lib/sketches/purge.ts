/**
 * 削除した作品の R2 を片付ける (#165 / ADR 0026)。
 *
 * 消すのは 2 種類 — Gist の下にあるリビジョンのコピー (`gists/<gistId>/`) と、
 * 作品の下にあるサムネイル (`thumbs/<sketchId>/` — 鍵の主体は作品 #445)。どちらも
 * 同じ `CONTENT` バケットにある。
 *
 * コピーを残すと、リビジョン台帳のバックフィル (`revision-backfill.ts`) が R2 を走査して
 * 見つけ直し、消したはずの台帳の行を戻してしまう。サムネイルの配信
 * (`/t/<sketchId>/...`) は D1 を引かないので、残っている間は誰にでも出る。
 */

import { invalidateFiles } from "../http/read-cache";
import { env } from "cloudflare:workers";

import { REVISION_KEY_PREFIX } from "./revision-store";
import { listUnpurgedDeletions, markContentPurged } from "./store";
import { thumbnailPrefix } from "./thumbnail";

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
  await invalidateFiles();
  await markContentPurged(env.DB, sketchId, Date.now());
}

/** 1 回の起動で再処理する tombstone の数。消し残しはふつう起きないので小さくてよい。 */
const SWEEP_LIMIT = 20;

/**
 * 削除の要求の中で消し切れなかった R2 を後から消す (Cron)。
 *
 * 1 件の失敗で残りを止めない。次の起動がまた処理する。
 */
export async function sweepDeletedSketches(): Promise<void> {
  const pending = await listUnpurgedDeletions(env.DB, SWEEP_LIMIT);
  for (const sketch of pending) {
    try {
      await purgeSketchContent(sketch.id, sketch.gistId);
    } catch {
      // 次の起動で再処理する。
    }
  }
}
