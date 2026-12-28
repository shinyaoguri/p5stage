/**
 * 本人のエディタに当てるスケッチ (#491 / ADR 0491)。
 *
 * 利用者が自分の作品を 1 つ選び、その `editor.css` と `editor.js` を本人のエディタだけが読む。名前では
 * 決めない — 他人のものを派生しただけで、その人のコードが本体のオリジンで動いてしまう。
 *
 * 渡すのは本人の、いま保存されている最新の版。閲覧者に見せる版 (編集の回の区切り) は待たない。
 */

import { env } from "cloudflare:workers";
import type { SketchFiles } from "@p5stage/shared";

import { resolveRevisionContent } from "../sketches/delivery";
import { getOwnedSketch } from "../sketches/store";
import { readEditorFiles, type EditorFiles } from "../sketches/editor-files";

export interface EditorSketchView {
  /** 選んでいる作品。選んでいなければ null。 */
  readonly sketchId: string | null;
  /** 当てる中身。まだ保存していないか、今は読めなければ null。 */
  readonly files: EditorFiles | null;
}

export async function getEditorSketchId(
  db: D1Database,
  userId: number
): Promise<string | null> {
  const row = await db
    .prepare(`SELECT editor_sketch_id AS id FROM users WHERE id = ?`)
    .bind(userId)
    .first<{ id: string | null }>();
  return row?.id ?? null;
}

export async function loadEditorSketch(
  userId: number
): Promise<EditorSketchView> {
  const id = await getEditorSketchId(env.DB, userId);
  // 持ち主は選ぶときにも確かめているが、本体で動くコードになるので読むときにも縛る。
  const sketch = id === null ? null : await getOwnedSketch(env.DB, id, userId);
  if (sketch === null) return { sketchId: null, files: null };
  const { gistId, currentRevision } = sketch;
  if (gistId === null || currentRevision === null)
    return { sketchId: sketch.id, files: null };
  const content = await resolveRevisionContent(gistId, currentRevision);
  const files: SketchFiles | null =
    content.kind === "ready" ? content.files : null;
  return {
    sketchId: sketch.id,
    files: files === null ? null : readEditorFiles(files),
  };
}

/**
 * エディタに当てる作品を選ぶ・やめる (null)。選べるのは本人の作品だけで、そうでなければ何も書かずに
 * false を返す (他人の作品と無い ID を区別しない)。
 */
export async function setEditorSketch(
  db: D1Database,
  userId: number,
  sketchId: string | null
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE users SET editor_sketch_id = ?1
        WHERE id = ?2
          AND (?1 IS NULL OR EXISTS (
            SELECT 1 FROM sketches
             WHERE id = ?1 AND owner_id = ?2 AND deleted_at IS NULL
          ))`
    )
    .bind(sketchId, userId)
    .run();
  return (result.meta.changes ?? 0) > 0;
}
