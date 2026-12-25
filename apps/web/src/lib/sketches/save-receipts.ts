/**
 * 受け取った保存の ID の控え (#1228 / ADR 1228)。
 *
 * 保存は受け取れたのに応答だけが失われると、エディタは同じ中身を送り直す。編集元はもう最後の版では
 * ないので、ID が無ければ「別のタブか GitHub で先に保存された」と取り違える。エディタが保存ごとに
 * 付ける ID を版の台帳 (`gist_revisions.save_id`) に残し、送り直しには前にできた版を返す。
 *
 * - 書くのは**受け取った版だけ**。Gist へ後から送る経路では、控えに載せるのと同じトランザクションで
 *   書く (`pushRevisions`)。GitHub へ直接書く経路では、GitHub に書けた後にここで書く
 * - 付け直された版 (`revision-aliases.ts`) は**たどらず、受け取ったときの ID のまま返す**。付け直した版には
 *   エディタの知らない外部編集が入っている。それを編集元として渡すと、次の保存が外部編集を消す
 * - 台帳から片付いた版は見つからない。今までどおりの競合の扱いになる
 */

/** エディタが付ける ID の形 (`crypto.randomUUID`)。 */
const SAVE_ID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** 本文の `saveId`。無い (前の版の画面)・形が違えば null。 */
export function readSaveId(body: unknown): string | null {
  const value = (body as { saveId?: unknown } | null)?.saveId;
  return typeof value === "string" && SAVE_ID_PATTERN.test(value)
    ? value
    : null;
}

/** 受け取り済みの保存。 */
export interface ReceivedSave {
  readonly revision: string;
  /** 台帳に載った時刻。Gist へ後から送る経路では、版の時刻 (`committedAt`) と同じ。 */
  readonly createdAt: number;
}

/**
 * 送られた順の ID のうち、先頭から続けて受け取っている分の版。1 つも受け取っていなければ空。
 *
 * まとめての保存 (#913) は全部を受け取るか断るかなので、受け取り済みの版は必ず先頭から続く。
 */
export async function findReceivedSaves(
  db: D1Database,
  gistId: string,
  saveIds: readonly (string | null)[]
): Promise<ReceivedSave[]> {
  const known = saveIds.filter((id) => id !== null);
  if (known.length === 0) return [];
  const { results } = await db
    .prepare(
      `SELECT revision, created_at, save_id FROM gist_revisions
        WHERE gist_id = ? AND save_id IN (SELECT value FROM json_each(?))`
    )
    .bind(gistId, JSON.stringify(known))
    .all<{ revision: string; created_at: number; save_id: string }>();
  const byId = new Map(results.map((row) => [row.save_id, row]));
  const received: ReceivedSave[] = [];
  for (const id of saveIds) {
    const row = id === null ? undefined : byId.get(id);
    if (row === undefined) break;
    received.push({ revision: row.revision, createdAt: row.created_at });
  }
  return received;
}

/**
 * GitHub へ直接書いた保存の ID を、その版の台帳の行に書く。**投げない** — 書けなくても保存は
 * 済んでいて、送り直しが今までどおり競合と扱われるだけ。
 */
export async function recordReceivedSave(
  db: D1Database,
  gistId: string,
  revision: string,
  saveId: string | null
): Promise<void> {
  if (saveId === null) return;
  try {
    await db
      .prepare(
        `UPDATE gist_revisions SET save_id = ?
          WHERE gist_id = ? AND revision = ? AND save_id IS NULL`
      )
      .bind(saveId, gistId, revision)
      .run();
  } catch (error) {
    console.error("保存の ID を残せませんでした", gistId, error);
  }
}
