/**
 * Cast で作品を上演してよいか (#1213 / ADR 1109)。選択時の確認と、上演の開始・差し替えの直前の
 * 確認が、同じ判定を通る。
 */

import { env } from "cloudflare:workers";

import { jsonError, requireSession } from "../http/api";
import { canUseOperation } from "../release/access";
import type { ActiveSession } from "../session/store";
import { isSketchId } from "../sketches/id";
import type { Sketch, SketchWithOwner } from "../sketches/sketch";
import { getSketchWithOwner } from "../sketches/store";

/** 自作は公開・限定公開のどちらでも、他人の作品は公開中だけ。 */
export function canPerformWork(
  sketch: Pick<Sketch, "ownerId" | "visibility">,
  viewerId: number
): boolean {
  return sketch.ownerId === viewerId || sketch.visibility === "public";
}

/** Cast の画面へ返す作品。 */
export interface CastWork {
  readonly id: string;
  readonly title: string;
  readonly author: string;
  readonly visibility: Sketch["visibility"];
  /** 上演する人の自作か。 */
  readonly own: boolean;
}

/** ログインしていて、この環境で Cast を使える人のセッション。だめなら断る応答を返す。 */
export async function requireCastSession(
  request: Request
): Promise<{ session: ActiveSession } | { response: Response }> {
  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth;
  return canUseOperation(request, auth.session, { kind: "cast.perform" })
    ? { session: auth.session }
    : {
        response: jsonError(
          403,
          "cast_unavailable",
          "この環境では Cast を使えません"
        ),
      };
}

/**
 * 上演してよい作品を引く。だめなら断る応答を返す。
 *
 * 無い作品と、他人の限定公開の作品は同じ答えにする (限定公開の作品があることを漏らさない)。
 */
export async function requirePerformableWork(
  request: Request,
  id: string
): Promise<
  | { session: ActiveSession; sketch: SketchWithOwner; work: CastWork }
  | { response: Response }
> {
  const auth = await requireCastSession(request);
  if ("response" in auth) return auth;

  const viewerId = auth.session.user.id;
  const sketch = isSketchId(id) ? await getSketchWithOwner(env.DB, id) : null;
  if (sketch === null || !canPerformWork(sketch, viewerId)) {
    return {
      response: jsonError(
        404,
        "work_unavailable",
        "作品が見つからないか、公開されていないので映せません"
      ),
    };
  }
  return {
    session: auth.session,
    sketch,
    work: {
      id: sketch.id,
      title: sketch.title,
      author: sketch.ownerLogin,
      visibility: sketch.visibility,
      own: sketch.ownerId === viewerId,
    },
  };
}
