/** エディタに当てるスケッチ (#491 / ADR 0491) の、サーバーとのやりとりと、この端末に残す記録。 */

import { createStore } from "../storage/idb-store";
import type { EditorSketchAnswer, EditorSketchRecord } from "./editor-sketch";

const ENDPOINT = "/api/users/me/editor";
const RECORD_KEY = "editor-sketch";

const store = createStore<unknown>("settings");

const textOrNull = (value: unknown) =>
  typeof value === "string" ? value : null;

/** 壊れた記録は無いものとして扱う。スクリプトは尋ね直しになる。 */
export function sanitizeRecord(value: unknown): EditorSketchRecord | null {
  if (typeof value !== "object" || value === null) return null;
  const { userId, css, approved, declined } = value as Record<string, unknown>;
  if (typeof userId !== "number") return null;
  return {
    userId,
    css: textOrNull(css) ?? "",
    approved: textOrNull(approved),
    declined: textOrNull(declined),
  };
}

export async function loadRecord(): Promise<EditorSketchRecord | null> {
  return sanitizeRecord(await store.get(RECORD_KEY).catch(() => null));
}

let writes: Promise<void> = Promise.resolve();

/** 順に書く。書けない端末では、開くたびに尋ね直すだけで済む。 */
export function saveRecord(record: EditorSketchRecord | null): void {
  writes = writes
    .then(() =>
      record === null ? store.delete(RECORD_KEY) : store.put(RECORD_KEY, record)
    )
    .catch(() => undefined);
}

export const recordWritten = (): Promise<void> => writes;

export async function fetchEditorSketch(): Promise<EditorSketchAnswer | null> {
  const response = await fetch(ENDPOINT);
  if (response.status === 401) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()) as EditorSketchAnswer;
}

export async function chooseEditorSketch(
  sketchId: string | null
): Promise<void> {
  const response = await fetch(ENDPOINT, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sketchId }),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
}
