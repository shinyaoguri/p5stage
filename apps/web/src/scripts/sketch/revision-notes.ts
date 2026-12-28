/** 版のメモ (#1566 / ADR 1566) の、作者とサーバーのやりとり。 */

import { sketchMessages } from "../../lib/i18n/sketch";
import { apiMessage, pageLocale } from "../ui/page-locale";

const t = sketchMessages(pageLocale());

/** 保存できなかった。`message` はそのまま画面に出す。 */
export class NoteError extends Error {
  override readonly name = "NoteError";
}

/** 自分の作品のメモのすべて。版の SHA から文へ。取れなければ投げる。 */
export async function fetchNotes(
  sketchId: string
): Promise<Map<string, string>> {
  const response = await fetch(
    `/api/sketches/${encodeURIComponent(sketchId)}/notes`,
    { cache: "no-store" }
  );
  if (!response.ok)
    throw new Error(`メモを取得できません (${response.status})`);
  const { notes } = (await response.json()) as {
    notes: { revision: string; note: string }[];
  };
  return new Map(notes.map(({ revision, note }) => [revision, note]));
}

/** メモを保存し、整えられた文を返す。空なら消える。だめなら {@link NoteError} を投げる。 */
export async function saveNote(
  sketchId: string,
  revision: string,
  note: string
): Promise<string> {
  let response: Response;
  try {
    response = await fetch(
      `/api/sketches/${encodeURIComponent(sketchId)}/revisions/${encodeURIComponent(revision)}/note`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note }),
        keepalive: true,
      }
    );
  } catch {
    throw new NoteError(t.noteFailed);
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new NoteError(apiMessage(body) ?? t.noteFailed);
  const saved = (body as { note?: unknown } | null)?.note;
  return typeof saved === "string" ? saved : note;
}
