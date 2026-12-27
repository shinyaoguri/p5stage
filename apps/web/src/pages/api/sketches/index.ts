/**
 * 作品の作成と、自分の作品の一覧。
 *
 * ここで作るのは**器だけ**で、コードはまだ入らない。正本である Gist へ書き出すのは
 * 2-3 の担当で、そのとき `gist_id` が埋まる (ADR 0002)。
 *
 * `derivedFrom` を付けると、その作品の派生として作る (#1425 / ADR 1425)。教材を読みながら
 * 手元で書き換えた人が、初めて保存するときに通る。書き換えた後の中身は、ほかの新しい作品と
 * 同じく次の保存で届く。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { claimBlobs } from "../../../lib/assets/store";
import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
  requireTermsAccepted,
} from "../../../lib/http/api";
import {
  checkDailyLimit,
  creationLimitResponse,
} from "../../../lib/limits/response";
import {
  parseDerivedFrom,
  planDerivedDraft,
} from "../../../lib/sketches/derived-draft";
import {
  parseSketchInput,
  SketchInputError,
} from "../../../lib/sketches/sketch";
import { createSketch, listSketchesByOwner } from "../../../lib/sketches/store";

export const prerender = false;

/** 一覧で返す件数の上限。ページングは一覧 UI を作る Phase 5 で決める。 */
const LIST_LIMIT = 100;

export const POST: APIRoute = async ({ request, url }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const terms = await requireTermsAccepted(auth.session);
  if ("response" in terms) return terms.response;

  const parsed = await readJsonBody(request);
  if ("response" in parsed) return parsed.response;

  try {
    const input = parseSketchInput(parsed.body);
    const origin = parseDerivedFrom(parsed.body);
    const limited = await checkDailyLimit(
      env.DB,
      auth.session.user.id,
      "create",
      1,
      Date.now()
    );
    if (limited !== null) return limited;
    const derived =
      origin === null
        ? null
        : await planDerivedDraft(
            request,
            auth.session.user.id,
            origin,
            input.visibility
          );
    if (derived?.kind === "refused") return derived.response;
    // 作品より先に計上する (`createDerivedSketch` と同じ理由)。
    if (derived !== null) {
      await claimBlobs(
        env.DB,
        auth.session.user.id,
        derived.unclaimed,
        Date.now()
      );
    }
    const sketch = await createSketch(
      env.DB,
      auth.session.user.id,
      input,
      Date.now(),
      derived?.lineage ?? null
    );
    return Response.json(
      { sketch },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    if (error instanceof SketchInputError) {
      return jsonError(400, "invalid_input", error.message);
    }
    return creationLimitResponse(error);
  }
};

export const GET: APIRoute = async ({ request }) => {
  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const sketches = await listSketchesByOwner(
    env.DB,
    auth.session.user.id,
    LIST_LIMIT
  );

  return Response.json(
    { sketches },
    // 人によって内容が変わる応答なので、共有キャッシュに載せない。
    { headers: { "Cache-Control": "private, no-store" } }
  );
};
