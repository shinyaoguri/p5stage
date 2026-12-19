import { env } from "cloudflare:workers";
import {
  jsonError,
  rejectForeignOrigin,
  requireSession,
  requireTermsAccepted,
} from "../http/api";
import { readBodyLimited } from "../http/body";
import { parseStage, SCENE_BYTES, StageError } from "./model";
import { createStage, updateStage } from "./store";

export async function writer(request: Request, url: URL) {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign) return foreign;
  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const terms = await requireTermsAccepted(auth.session);
  if ("response" in terms) return terms.response;
  return auth.session.user.id;
}
export function json(value: unknown, status = 200) {
  return Response.json(value, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}
export async function save(request: Request, url: URL, id?: string) {
  const user = await writer(request, url);
  if (user instanceof Response) return user;
  const bytes = await readBodyLimited(request, SCENE_BYTES);
  if (!bytes)
    return jsonError(413, "too_large", "ステージのデータが大きすぎます");
  try {
    const value = JSON.parse(new TextDecoder().decode(bytes));
    const input = parseStage(value);
    if (id === undefined)
      return json(await createStage(env.DB, user, input), 201);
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
    throw error;
  }
}
