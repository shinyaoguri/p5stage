/** 保存したマッピングの API に共通の検査 (#1349)。 */

import type { CastMapping } from "@p5stage/shared";
import { env } from "cloudflare:workers";

import {
  jsonError,
  rejectForeignOrigin,
  requireSession,
  requireTermsAccepted,
} from "../http/api";
import { canUseOperation } from "../release/access";
import { refuseUnsupported } from "../release/required-feature";
import { readableStage } from "../stages/access";
import type { Stage } from "../stages/model";
import { getMapping, type StoredMapping } from "./mappings";

type Checked<T> = T | { readonly response: Response };

/** ログインしていて、この環境で Cast を使え、書き込むなら出どころと規約の同意も確かめた人。 */
export async function requireCastUser(
  request: Request,
  url: URL
): Promise<Checked<{ readonly userId: number }>> {
  const writes = request.method !== "GET";
  const foreign = writes ? rejectForeignOrigin(request, url) : null;
  if (foreign !== null) return { response: foreign };
  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth;
  if (!canUseOperation(request, auth.session, { kind: "cast.perform" })) {
    return {
      response: jsonError(
        403,
        "cast_unavailable",
        "この環境では Cast を使えません"
      ),
    };
  }
  if (writes) {
    const terms = await requireTermsAccepted(auth.session);
    if ("response" in terms) return terms;
  }
  return { userId: auth.session.user.id };
}

/** 紐づくステージ。見られなければ、マッピングも無いのと同じ答えにする。 */
export async function requireMappableStage(
  request: Request,
  stageId: string
): Promise<Checked<{ readonly stage: Stage }>> {
  const access = await readableStage(request, stageId);
  if (access === null || !access.browse) return { response: notFound() };
  const { stage } = access;
  const unsupported = refuseUnsupported(stage.requiredFeature, "stage");
  return unsupported === null ? { stage } : { response: unsupported };
}

/** ID を知っていてステージを見られる人が読めるマッピング。 */
export async function requireReadableMapping(
  request: Request,
  id: string
): Promise<
  Checked<{
    readonly stage: Stage;
    readonly stored: StoredMapping & { readonly mapping: CastMapping };
  }>
> {
  const stored = await getMapping(env.DB, id);
  if (stored === null) return { response: notFound() };
  const found = await requireMappableStage(request, stored.stageId);
  if ("response" in found) return found;
  const { mapping } = stored;
  // 新しい版が保存した形を、知らない版で開いて上書きしない。
  if (mapping === null) {
    return {
      response: jsonError(
        409,
        "mapping_unreadable",
        "このマッピングは、新しい版の p5stage で保存されているため開けません"
      ),
    };
  }
  return { stage: found.stage, stored: { ...stored, mapping } };
}

const notFound = (): Response =>
  jsonError(404, "not_found", "マッピングかステージが見つかりません");

export const invalidMapping = (): Response =>
  jsonError(400, "invalid_input", "名前は 1〜100 文字で入れてください");

export const mappingResponse = (value: unknown, status = 200): Response =>
  Response.json(value, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
