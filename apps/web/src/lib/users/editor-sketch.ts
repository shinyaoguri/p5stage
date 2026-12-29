/**
 * 本人のエディタ全体に当てるスケッチ (#491 / ADR 0491)。
 *
 * 「backstage」という名前の本人の作品を探し、その `editor.json`・`editor.css`・`editor.js` を
 * 本人にだけ渡す。
 *
 * 渡すのは、いま保存されている最新の版。閲覧者に見せる版 (編集の回の区切り) は待たない。
 */

import { env } from "cloudflare:workers";

import { resolveRevisionContent } from "../sketches/delivery";
import {
  BACKSTAGE_TITLE,
  readEditorFiles,
  type EditorFiles,
} from "../sketches/editor-files";

export interface BackstageView {
  /** 全体に当てる作品。無ければ null。 */
  readonly sketchId: string | null;
  /** 当てる中身。今は読めなければ null。 */
  readonly files: EditorFiles | null;
}

/**
 * 同じ名前が 2 つ以上あれば、先に作ったほう。後から人の backstage を派生しただけで、いま使っている
 * ものが入れ替わらないようにする。
 */
export async function loadBackstage(userId: number): Promise<BackstageView> {
  const row = await env.DB.prepare(
    `SELECT id, gist_id AS gistId, current_revision AS revision
       FROM sketches
      WHERE owner_id = ? AND title = ? COLLATE NOCASE AND deleted_at IS NULL
        AND gist_id IS NOT NULL AND current_revision IS NOT NULL
      ORDER BY created_at, id
      LIMIT 1`
  )
    .bind(userId, BACKSTAGE_TITLE)
    .first<{ id: string; gistId: string; revision: string }>();
  if (row === null) return { sketchId: null, files: null };
  const content = await resolveRevisionContent(row.gistId, row.revision);
  return {
    sketchId: row.id,
    files: content.kind === "ready" ? readEditorFiles(content.files) : null,
  };
}
