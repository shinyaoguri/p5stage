/**
 * 実行した版をまとめて保存する (#913 / ADR 0913)。
 *
 * Gist へ後から送る作品 (ADR 0153) だけが使う。版は 1 つずつ別の版になり、SHA も URL も
 * 1 版ずつの保存 (`files.ts`) と変わらない。まとめるのは通信と、R2・D1 への書き込みだけ。
 *
 * - **全部を受け取るか、1 つも受け取らないか。** 途中の版だけが履歴に現れることは無い
 * - 中身のせいで受け取れない版があれば、`runId` でどれかを返す。エディタはその版を外して送り直す
 * - 同期を始めていない作品は `batch_unavailable` で断る。最初の保存と GitHub へ直接書く作品は、
 *   1 版ずつの保存が受ける
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";
import type { SketchFiles } from "@p5stage/shared";

import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
  requireTermsAccepted,
  SKETCH_BODY_BYTES,
} from "../../../../lib/http/api";
import { refuseUnsupported } from "../../../../lib/release/required-feature";
import { matchesGist } from "../../../../lib/sketches/gist-binding";
import { isSketchId } from "../../../../lib/sketches/id";
import { licenseTextFrom } from "../../../../lib/sketches/license-sync";
import type { PushedRun } from "../../../../lib/sketches/push-save";
import { isSyncing } from "../../../../lib/sketches/push-save-flow";
import {
  decodeRunGroup,
  type ReceivedRun,
} from "../../../../lib/sketches/run-group";
import { saveByPush } from "../../../../lib/sketches/save-by-push";
import {
  checkManifests,
  gistDeleted,
  notFound,
  readBaseRevision,
  readFiles,
  readUrgent,
  revisionRequired,
  type RefusedRun,
} from "../../../../lib/sketches/save-http";
import {
  getLicenseLineage,
  getOwnedSketch,
} from "../../../../lib/sketches/store";

export const prerender = false;

/** 断る版の ID を応答に添える。 */
async function refuseRun(
  { index, response }: RefusedRun,
  runs: readonly ReceivedRun[]
): Promise<Response> {
  const body = (await response.json()) as Record<string, unknown>;
  return Response.json(
    { ...body, runId: runs[index]?.saveId },
    { status: response.status, headers: { "Cache-Control": "no-store" } }
  );
}

export const POST: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const terms = await requireTermsAccepted(auth.session);
  if ("response" in terms) return terms.response;

  const id = params.id ?? "";
  if (!isSketchId(id)) return notFound();

  const parsed = await readJsonBody(request, SKETCH_BODY_BYTES);
  if ("response" in parsed) return parsed.response;
  const group = decodeRunGroup(parsed.body, Date.now());
  if (group.kind === "too_large") {
    return jsonError(
      413,
      "group_too_large",
      "一度に保存できる大きさを超えています"
    );
  }
  if (group.kind === "invalid") {
    return jsonError(400, "invalid_runs", "保存する版を読み取れませんでした");
  }
  const baseRevision = readBaseRevision(parsed.body);
  if (baseRevision === null) return revisionRequired();

  const versions: SketchFiles[] = [];
  for (const [index, run] of group.runs.entries()) {
    const read = readFiles({ files: run.files });
    if ("response" in read) {
      return refuseRun({ index, response: read.response }, group.runs);
    }
    versions.push(read.files);
  }

  const { user } = auth.session;
  const sketch = await getOwnedSketch(env.DB, id, user.id);
  if (sketch === null) return notFound();
  if (sketch.gistDeletedAt !== null) return gistDeleted();
  const unsupported = refuseUnsupported(sketch.requiredFeature, "sketch");
  if (unsupported !== null) return unsupported;

  const { gistId } = sketch;
  if (
    gistId === null ||
    !(await matchesGist(env.DB, { gistId, ownerId: user.id })) ||
    !(await isSyncing(gistId))
  ) {
    return jsonError(
      409,
      "batch_unavailable",
      "この作品は 1 版ずつ保存してください"
    );
  }

  const [refused] = await checkManifests(user.id, versions);
  if (refused !== undefined) return refuseRun(refused, group.runs);

  const lineage = await getLicenseLineage(env.DB, sketch.id);
  const runs: PushedRun[] = [];
  for (const [index, { saveId, ranAt }] of group.runs.entries()) {
    const files = versions[index] as SketchFiles;
    const license = await licenseTextFrom(
      lineage,
      url.origin,
      sketch,
      user.login,
      files
    );
    runs.push({ files, license, saveId, ranAt });
  }

  const saved = await saveByPush({
    sketch,
    gistId,
    authorLogin: user.login,
    runs,
    baseRevision,
    urgent: readUrgent(parsed.body),
  });
  return saved instanceof Response ? saved : refuseRun(saved, group.runs);
};
