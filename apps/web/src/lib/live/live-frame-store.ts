/**
 * 作業中だけの画像 (#919 / ADR 0144) の置き場。
 *
 * 実体は配信用の R2 (`CONTENT`) の `live-frames/<sketchId>`。1 作品に 1 つだけで、**書くのと
 * 消すのは作品の Durable Object (`channel.ts`) が順番に行う** — 作者が止めたのと行き違いに届いた
 * 画像が、消した後に書かれて残らないように。例外は作品ごと消えるとき (`purge.ts`) と、期限切れの
 * 回収 (下の `sweepLiveFrames`)。
 *
 * R2 は書き込み・削除の直後から同じ答えを返す (強い整合性) ので、消した画像が後から出ることは無い。
 */

import {
  formatLiveFrameMeta,
  isLiveFrameCurrent,
  isLiveFrameExpired,
  LIVE_FRAME_KEY_PREFIX,
  LIVE_FRAME_MIME,
  liveFrameKey,
  liveFrameSession,
  readLiveFrameMeta,
  type LiveFrameMeta,
  type LiveFrameSubject,
} from "./live-frame";

export async function putLiveFrame(
  bucket: Pick<R2Bucket, "put">,
  sketchId: string,
  bytes: ArrayBuffer | Uint8Array,
  meta: LiveFrameMeta
): Promise<void> {
  await bucket.put(liveFrameKey(sketchId), bytes, {
    httpMetadata: { contentType: LIVE_FRAME_MIME },
    customMetadata: formatLiveFrameMeta(meta),
  });
}

/** 消す。無くても失敗しない。 */
export async function deleteLiveFrame(
  bucket: Pick<R2Bucket, "delete">,
  sketchId: string
): Promise<void> {
  await bucket.delete(liveFrameKey(sketchId));
}

/** 今の回の画像の中身。無い・前の回のもの・期限切れなら null。 */
export async function readLiveFrame(
  bucket: Pick<R2Bucket, "get">,
  sketch: LiveFrameSubject & { readonly id: string },
  now: number
): Promise<R2ObjectBody | null> {
  const session = liveFrameSession(sketch);
  if (session === null) return null;
  const object = await bucket.get(liveFrameKey(sketch.id));
  if (object === null) return null;
  const meta = readLiveFrameMeta(object.customMetadata);
  if (meta !== null && isLiveFrameCurrent(meta, session, now)) return object;
  // 読まない中身を放っておくと、ランタイムが読み残しとして警告する。
  await object.body.cancel();
  return null;
}

/**
 * 並べる作品のうち、今の回の画像があるものを調べる (中身は読まない)。
 *
 * 1 件の失敗はその 1 枚が無いのと同じに扱う — 画像が引けなくても、タイルは登録サムネイルで
 * 成り立つ。
 */
export async function findLiveFrames(
  bucket: Pick<R2Bucket, "head">,
  sketches: readonly (LiveFrameSubject & { readonly id: string })[],
  now: number
): Promise<Map<string, LiveFrameMeta>> {
  const found = await Promise.all(
    sketches.map(async (sketch): Promise<[string, LiveFrameMeta] | null> => {
      const session = liveFrameSession(sketch);
      if (session === null) return null;
      try {
        const object = await bucket.head(liveFrameKey(sketch.id));
        const meta = readLiveFrameMeta(object?.customMetadata);
        return meta !== null && isLiveFrameCurrent(meta, session, now)
          ? [sketch.id, meta]
          : null;
      } catch (error) {
        console.error("作業中の画像を調べられませんでした", sketch.id, error);
        return null;
      }
    })
  );
  return new Map(found.filter((item) => item !== null));
}

/** 1 回の一覧で見る数と、1 起動で一覧を引く回数の上限。 */
const SWEEP_PAGE = 500;
export const LIVE_FRAME_SWEEP_PAGES = 20;

/** 1 起動の結果。ほかの日次ジョブと同じく 1 行のログに残す。 */
export interface LiveFrameSweepReport {
  readonly scanned: number;
  readonly deleted: number;
  /** 上限まで見ても終わらなかったか。 */
  readonly limited: boolean;
}

/**
 * 期限を過ぎた画像を消す (日次の Cron)。
 *
 * ふだんは作業が終わった時点で Durable Object が消しているので、ここで見つかるのは消し損ねた
 * ものだけ。添えた値の読めないものも消す (いつまで置いてよいか分からない画像を残さない)。
 * 日付の境目をまたいで作業中の作品の画像は、期限が来ていないので残る。
 */
export async function sweepLiveFrames(
  bucket: Pick<R2Bucket, "list" | "delete">,
  now: number
): Promise<LiveFrameSweepReport> {
  let cursor: string | undefined;
  let scanned = 0;
  let deleted = 0;
  let limited = false;
  for (let page = 0; ; page += 1) {
    if (page >= LIVE_FRAME_SWEEP_PAGES) {
      limited = true;
      break;
    }
    const listed = await bucket.list({
      prefix: LIVE_FRAME_KEY_PREFIX,
      limit: SWEEP_PAGE,
      include: ["customMetadata"],
      ...(cursor === undefined ? {} : { cursor }),
    });
    const expired = listed.objects
      .filter((object) => {
        const meta = readLiveFrameMeta(object.customMetadata);
        return meta === null || isLiveFrameExpired(meta, now);
      })
      .map((object) => object.key);
    if (expired.length > 0) await bucket.delete(expired);
    scanned += listed.objects.length;
    deleted += expired.length;
    if (!listed.truncated) break;
    cursor = listed.cursor;
  }
  const report = { scanned, deleted, limited };
  console.log("live-frames", JSON.stringify(report));
  return report;
}
