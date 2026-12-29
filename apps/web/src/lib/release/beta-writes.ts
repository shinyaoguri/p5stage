/**
 * 書き込む API を、Beta で受け付けるかの分類 (#1235 / ADR 1214)。
 *
 * Beta は本番と同じデータを、少し新しい版で扱う。Beta の版の不具合で本番の作品を失わないよう、消すと
 * 同じ画面からは元に戻せない操作を Beta では断る。API ごとに書くと付け忘れるので、middleware が
 * ここを 1 度に引く。表に無い書き込みも Beta では断り、書き忘れはテスト (`beta-writes.test.ts`) が落とす。
 */

import { jsonError } from "../http/api";
import { workerEnvironment } from "../http/edge-cache";
import { phaseOf, type Feature } from "./stages";

/**
 * - `anywhere` … Beta でも受け付ける。元に戻せるか、足す・書き換えるだけの操作
 * - `production` … 本番でだけ受け付ける。消すと同じ画面からは元に戻せない操作
 * - 機能の名前 … `production` と同じ操作だが、その機能がまだ本番に無いあいだは Beta で受け付ける。
 *   断ると、どこからも消せなくなる (#1168)
 */
type WritePlace = "anywhere" | "production" | Feature;

/** キーは `<メソッド> <Astro の経路>`。いいねを外す・結果を伏せる・外した人を戻すは、元に戻せる。 */
export const API_WRITES: Readonly<Record<string, WritePlace>> = {
  "POST /api/admin/reports/[sketchId]": "anywhere",
  "POST /api/admin/reports/collections/[collectionId]": "anywhere",
  "POST /api/admin/reports/feedback/[feedbackId]": "anywhere",
  "POST /api/admin/reports/studios/[studioId]": "anywhere",
  "POST /api/assets": "anywhere",
  "DELETE /api/assets/[sha256]": "production",
  "PUT /api/assets/[sha256]": "anywhere",
  "POST /api/auth/logout": "anywhere",
  "PUT /api/cast/collections/[ref]": "anywhere",
  "POST /api/cast/collections/[ref]": "anywhere",
  "POST /api/cast/mappings": "anywhere",
  "PUT /api/cast/mappings/[id]": "anywhere",
  "PUT /api/cast/performances": "anywhere",
  "DELETE /api/cast/performances": "anywhere",
  "POST /api/cast/works/[id]/perform": "anywhere",
  "POST /api/collections": "anywhere",
  "DELETE /api/collections/[id]": "personalCollections",
  "PATCH /api/collections/[id]": "anywhere",
  "POST /api/collections/[id]/report": "anywhere",
  "POST /api/collections/[id]/sketches": "anywhere",
  "DELETE /api/follows/[login]": "anywhere",
  "PUT /api/follows/[login]": "anywhere",
  "PUT /api/notices/seen": "anywhere",
  "DELETE /api/research/log": "production",
  "PUT /api/research/recording": "anywhere",
  "POST /api/research/visits": "anywhere",
  "POST /api/research/visits/[id]/events": "anywhere",
  "POST /api/sketches": "anywhere",
  "DELETE /api/sketches/[id]": "production",
  "PATCH /api/sketches/[id]": "anywhere",
  "PUT /api/sketches/[id]/files": "anywhere",
  "POST /api/sketches/[id]/runs": "anywhere",
  "POST /api/sketches/[id]/fork": "anywhere",
  "POST /api/sketches/[id]/gist-title": "anywhere",
  "DELETE /api/sketches/[id]/like": "anywhere",
  "PUT /api/sketches/[id]/like": "anywhere",
  "POST /api/sketches/[id]/live-frame": "anywhere",
  "PUT /api/sketches/[id]/live/reactions": "anywhere",
  "POST /api/sketches/[id]/motion": "anywhere",
  "POST /api/sketches/[id]/report": "anywhere",
  "PUT /api/sketches/[id]/revisions/[rev]/note": "anywhere",
  "POST /api/sketches/[id]/seal": "anywhere",
  "PUT /api/sketches/[id]/sessions/[seq]": "anywhere",
  "POST /api/sketches/[id]/sync": "anywhere",
  "POST /api/sketches/[id]/sync/copy": "anywhere",
  "POST /api/sketches/[id]/thumbnail": "anywhere",
  "POST /api/sketches/[id]/view": "anywhere",
  "POST /api/stages": "anywhere",
  "PUT /api/stages/[id]": "anywhere",
  "POST /api/stages/models": "anywhere",
  "POST /api/studios": "anywhere",
  "DELETE /api/studios/[id]": "studioParticipation",
  "PATCH /api/studios/[id]": "anywhere",
  "POST /api/studios/[id]/collections": "anywhere",
  "PUT /api/studios/[id]/collections": "anywhere",
  "DELETE /api/studios/[id]/collections/[cid]": "studioParticipation",
  "PATCH /api/studios/[id]/collections/[cid]": "anywhere",
  "POST /api/studios/[id]/collections/[cid]/entries": "anywhere",
  "PUT /api/studios/[id]/collections/[cid]/entries": "anywhere",
  "DELETE /api/studios/[id]/collections/[cid]/entries/[sketchId]":
    "studioParticipation",
  "PUT /api/studios/[id]/collections/[cid]/entries/[sketchId]/award":
    "anywhere",
  "POST /api/studios/[id]/collections/[cid]/entries/[sketchId]/feedback":
    "anywhere",
  "DELETE /api/studios/[id]/collections/[cid]/results": "anywhere",
  "POST /api/studios/[id]/collections/[cid]/results": "anywhere",
  "POST /api/studios/[id]/collections/[cid]/reveal": "anywhere",
  "PUT /api/studios/[id]/collections/[cid]/show": "anywhere",
  "POST /api/studios/[id]/duplicate": "anywhere",
  "DELETE /api/studios/[id]/feedback/[feedbackId]": "studioParticipation",
  "POST /api/studios/[id]/feedback/[feedbackId]/report": "anywhere",
  "POST /api/studios/[id]/join": "anywhere",
  "DELETE /api/studios/[id]/members/[userId]": "studioParticipation",
  "PUT /api/studios/[id]/members/[userId]": "anywhere",
  "PUT /api/studios/[id]/name": "anywhere",
  "DELETE /api/studios/[id]/removals/[userId]": "anywhere",
  "POST /api/studios/[id]/report": "anywhere",
  "POST /api/terms/acceptances": "anywhere",
  "PATCH /api/users/me/editor-settings": "anywhere",
  "PUT /api/users/me/headline": "anywhere",
};

const READS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

/** Beta で受け付けない書き込みなら 403 の応答を返す。通してよければ null。 */
export function betaWriteRefused(
  request: Request,
  routePattern: string
): Response | null {
  if (workerEnvironment() !== "beta" || READS.has(request.method)) return null;
  const place = API_WRITES[`${request.method} ${routePattern}`];
  if (place === "anywhere") return null;
  if (
    place !== undefined &&
    place !== "production" &&
    phaseOf(place) !== "production"
  )
    return null;
  return jsonError(
    403,
    "production_only",
    "Beta ではこの操作を受け付けていません。本番の同じ画面から行ってください"
  );
}
