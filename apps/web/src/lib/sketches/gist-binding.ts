import { env } from "cloudflare:workers";
import { GistError, deleteGist } from "../github/gist";
import { webEnvironment } from "../http/environment";
import { isGistId, GIST_IN_SCOPE, type GistScope } from "./gist-ref";

/**
 * 作品の台帳に記録・照合する環境。認証と同じ Worker 設定を使い、リクエストから選ばせない (ADR 1148)。
 *
 * Beta は本番と同じ台帳なので `production` として扱う (ADR 1214)。Beta で作った作品も本番の作品で、
 * Gist へ送る Durable Object (本番の Worker で動く) が同じ作品として照合できる。
 */
export function gistScope(): GistScope {
  const scope = webEnvironment(env as unknown as Record<string, unknown>);
  if (scope === null)
    throw new GistError("api", "保存環境を確認できませんでした");
  return scope === "beta" ? "production" : scope;
}

type Binding = { id: string; ownerId: number; gistId: string | null };

/** キューには作品 ID がないため、一意な gist_id で作品を引き直す。 */
export async function matchesGist(
  db: D1Database,
  subject: Binding | { id?: never; ownerId: number; gistId: string }
): Promise<boolean> {
  if (!subject.gistId || !isGistId(subject.gistId)) return false;
  const scope = gistScope();
  const row = await db
    .prepare(
      `SELECT s.id FROM sketches s
        WHERE s.gist_id = ? AND s.owner_id = ?
          AND s.deleted_at IS NULL AND s.gist_deleted_at IS NULL
          AND ${GIST_IN_SCOPE}`
    )
    .bind(subject.gistId, subject.ownerId, scope, scope)
    .first<{ id: string }>();
  return row !== null && (subject.id === undefined || row.id === subject.id);
}

export async function requireGist(db: D1Database, subject: Binding) {
  if (!(await matchesGist(db, subject)))
    throw new GistError("api", "作品の保存先を確認できませんでした");
}

/** 作成直後の競合でも、登録済みのものは削除しない。削除済み作品の対応も含む。 */
export async function discardNewGist(
  db: D1Database,
  apiOrigin: string,
  token: string,
  gistId: string
): Promise<void> {
  try {
    const registered = await db
      .prepare("SELECT 1 FROM sketches WHERE gist_id = ?")
      .bind(gistId)
      .first();
    if (registered === null) await deleteGist(apiOrigin, token, gistId);
  } catch {
    // 保存に失敗した元の理由を伝える。台帳が読めないときも削除しない。
  }
}
