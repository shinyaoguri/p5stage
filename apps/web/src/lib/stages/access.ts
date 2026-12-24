import { env } from "cloudflare:workers";
import { canUseOperation } from "../release/access";
import { featureOffered } from "../release/required-feature";
import { currentSession } from "../session/context";
import { getStage } from "./store";

export async function stageAccess(request: Request) {
  const session = await currentSession(request, Date.now());
  const browse = canUseOperation(request, session, { kind: "stage.view" });
  // 一般公開中は未ログインでもログイン案内への入口を残す。
  const create =
    browse &&
    canUseOperation(request, session, {
      kind: session ? "stage.create" : "stage.entry",
    });
  return { session, browse, create };
}

/** 一覧には使わない。詳細 URL とその模型・素材を、本人だけに残す。 */
export async function readableStage(
  request: Request,
  id: string,
  download = false
) {
  const { session, browse } = await stageAccess(request);
  // 本人に残す例外は本体での閲覧と退避に限る。Cast からの CORS には適用しない。
  const origin = request.headers.get("Origin");
  if (
    (!browse || download) &&
    (!session || (origin && origin !== new URL(request.url).origin))
  )
    return null;
  const stage = await getStage(env.DB, id);
  if (!stage) return null;
  const ownerId = stage.ownerId;
  const own = canUseOperation(request, session, { kind: "own.view", ownerId });
  const canExport = canUseOperation(request, session, {
    kind: "own.export",
    ownerId,
  });
  if (download ? !canExport : !browse && !own) return null;
  const supported = featureOffered(stage.requiredFeature);
  return {
    stage,
    browse,
    canExport,
    edit:
      browse &&
      supported &&
      canUseOperation(request, session, { kind: "stage.edit", ownerId }),
    copy:
      browse &&
      supported &&
      canUseOperation(request, session, {
        kind: session ? "stage.copy" : "stage.entry",
      }),
  };
}
