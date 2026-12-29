/** エディタに当てるスケッチ (#491 / ADR 0491) の、サーバーとのやりとりと、この端末に残す記録。 */

import { createStore } from "../storage/idb-store";
import type { BackstageAnswer, EditorSketchRecord } from "./editor-sketch";

const ENDPOINT = "/api/users/me/editor";
const RECORD_KEY = "editor-sketch";

const store = createStore<unknown>("settings");

const texts = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];

/** 壊れた記録は無いものとして扱う。スクリプトは尋ね直しになる。 */
export function sanitizeRecord(value: unknown): EditorSketchRecord | null {
  if (typeof value !== "object" || value === null) return null;
  const { userId, settings, css, approved, declined } = value as Record<
    string,
    unknown
  >;
  if (typeof userId !== "number") return null;
  return {
    userId,
    settings: typeof settings === "string" ? settings : "",
    css: typeof css === "string" ? css : "",
    approved: texts(approved),
    declined: texts(declined),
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

export async function fetchBackstage(): Promise<BackstageAnswer | null> {
  const response = await fetch(ENDPOINT);
  // 断られたときも本文を読み切る。残すと、通信が終わらないままになる。
  const body: unknown = await response.json();
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return body as BackstageAnswer | null;
}
