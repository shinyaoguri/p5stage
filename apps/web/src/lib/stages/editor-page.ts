import { env } from "cloudflare:workers";
import { canUseOperation } from "../release/access";
import { featureOffered } from "../release/required-feature";
import { stageAccess } from "./access";
import { getStage } from "./store";

export async function editorPage(
  request: Request,
  key: string | null,
  copy: boolean
) {
  const { session, create } = await stageAccess(request);
  if (
    !create ||
    (session &&
      copy &&
      !canUseOperation(request, session, { kind: "stage.copy" }))
  )
    return { status: 403, stage: null, copy, unavailable: true };
  if (!session) return { status: 401, stage: null, copy };
  if (key === null) return { status: 200, stage: null, copy };
  const stage = await getStage(env.DB, key);
  if (!stage) return { status: 404, stage: null, copy };
  const allowed =
    copy ||
    canUseOperation(request, session, {
      kind: "stage.edit",
      ownerId: stage.ownerId,
    });
  if (!allowed) return { status: 403, stage, copy };
  return {
    status: featureOffered(stage.requiredFeature) ? 200 : 409,
    stage,
    copy,
  };
}
