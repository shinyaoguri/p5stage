import { env } from "cloudflare:workers";
import {
  jsonError,
  rejectForeignOrigin,
  requireSession,
  requireTermsAccepted,
} from "../http/api";
import { readBodyLimited } from "../http/body";
import { checkDailyLimit, creationLimitResponse } from "../limits/response";
import { parseStage, SCENE_BYTES, StageError } from "./model";
import { canUseOperation } from "../release/access";
import { refuseUnsupported } from "../release/required-feature";
import { createStage, getStage, updateStage } from "./store";

export async function writer(
  request: Request,
  url: URL,
  action: "stage.create" | "stage.copy" | "stage.uploadModel" | { id: string }
) {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign) return foreign;
  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const terms = await requireTermsAccepted(auth.session);
  if ("response" in terms) return terms.response;
  const { session } = auth;
  const unavailable = () =>
    jsonError(
      403,
      "stage_unavailable",
      "この環境ではステージを保存できません。入力内容を手元に保存できます。"
    );
  if (
    !canUseOperation(request, session, { kind: "stage.view" }) ||
    !canUseOperation(request, session, {
      kind: typeof action === "string" ? action : "stage.entry",
    })
  )
    return unavailable();
  if (typeof action !== "string") {
    const stage = await getStage(env.DB, action.id);
    if (!stage) return jsonError(404, "not_found");
    if (
      !canUseOperation(request, session, {
        kind: "stage.save",
        ownerId: stage.ownerId,
      })
    )
      return jsonError(403, "forbidden", "持ち主だけが編集できます");
    const unsupported = refuseUnsupported(stage.requiredFeature, "stage");
    if (unsupported) return unsupported;
  }
  return session.user.id;
}
export function json(value: unknown, status = 200) {
  return Response.json(value, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}
export async function save(request: Request, url: URL, id?: string) {
  const user = await writer(
    request,
    url,
    id !== undefined
      ? { id }
      : url.searchParams.has("from")
        ? "stage.copy"
        : "stage.create"
  );
  if (user instanceof Response) return user;
  // 複製は元の中身を写すので、元の印を引き継ぐ (#1237)。
  const from = id === undefined ? url.searchParams.get("from") : null;
  const source = from === null ? null : await getStage(env.DB, from);
  const required = source?.requiredFeature ?? null;
  const unsupported = refuseUnsupported(required, "stage");
  if (unsupported) return unsupported;
  const bytes = await readBodyLimited(request, SCENE_BYTES);
  if (!bytes)
    return jsonError(413, "too_large", "ステージのデータが大きすぎます");
  try {
    const value = JSON.parse(new TextDecoder().decode(bytes));
    const input = parseStage(value);
    if (id === undefined) {
      const limited = await checkDailyLimit(
        env.DB,
        user,
        "create",
        1,
        Date.now()
      );
      if (limited !== null) return limited;
      return json(await createStage(env.DB, user, input, required), 201);
    }
    if (!Number.isSafeInteger(value.revision))
      return jsonError(400, "invalid_revision");
    const result = await updateStage(env.DB, user, id, value.revision, input);
    if (result === "forbidden")
      return jsonError(403, "forbidden", "持ち主だけが編集できます");
    if (result === "conflict")
      return jsonError(
        409,
        "conflict",
        "別の画面で保存されました。変更を残すには複製してください"
      );
    if (result === "missing") return jsonError(404, "not_found");
    return json(result);
  } catch (error) {
    if (error instanceof StageError)
      return jsonError(400, "invalid_input", error.message);
    if (error instanceof SyntaxError) return jsonError(400, "invalid_body");
    return creationLimitResponse(error);
  }
}
