import { env } from "cloudflare:workers";
import { currentSession } from "../session/context";
import { getStage } from "./store";

export async function editorPage(
  request: Request,
  key: string | null,
  copy: boolean
) {
  const session = await currentSession(request, Date.now());
  const stage = session && key ? await getStage(env.DB, key) : null;
  const status = !session
    ? 401
    : key && !stage
      ? 404
      : !copy && stage && stage.ownerId !== session.user.id
        ? 403
        : 200;
  return { status, stage, copy };
}
