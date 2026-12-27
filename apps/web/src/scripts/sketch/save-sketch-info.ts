/**
 * 作品の情報 (説明・タグ・AI の関与の申告・何を変えたか) を正本 (D1) へ送る (Phase 5 / #85)。
 *
 * どれも置き場は D1。GitHub 側に置き場が無い上、あちらに書けば保存のリクエストが 1 つ増える —
 * 発見のための情報は p5stage が持つ (ADR 0002)。AI の関与だけは Gist のタイトルファイルにも
 * 写すが、作品名と同じく呼び出し側が後から `POST .../gist-title` で行う (#458 / ADR 0071)。
 *
 * 変えたものだけを送る。手が止まるたびに送る (ADR 1461) ので、触っていない欄まで送ると、
 * 別のタブで直した値を古い値で戻してしまう。
 */

import { saveRequest, type SaveResult } from "../autosave/save-request";
import type { SketchInfo } from "./sketch-info";

/** `previous` から変えたもの。無ければ null。 */
export function changedSketchInfo(
  info: SketchInfo,
  previous: SketchInfo
): Partial<SketchInfo> | null {
  const changed = {
    ...(info.description === previous.description
      ? {}
      : { description: info.description }),
    ...(info.tags.join() === previous.tags.join() ? {} : { tags: info.tags }),
    ...(info.aiInvolvement === previous.aiInvolvement
      ? {}
      : { aiInvolvement: info.aiInvolvement }),
    ...(info.remixNote === null || info.remixNote === previous.remixNote
      ? {}
      : { remixNote: info.remixNote }),
  };
  return Object.keys(changed).length === 0 ? null : changed;
}

export function saveSketchInfo(
  sketchId: string,
  changed: Partial<SketchInfo>
): Promise<SaveResult> {
  return saveRequest(
    `/api/sketches/${encodeURIComponent(sketchId)}`,
    "PATCH",
    changed
  );
}
