/**
 * 版の中身を取る (`/api/sketches/:id/revisions/:rev`)。
 *
 * 一覧のカードのホバー再生 (ADR 0040) と、コレクションのページの大きく見る枠 (#918) が同じ道で
 * 取る。取れなければ null — 呼び出し側は静止画のまま・今の表示のままにする。
 */

import { parseSketchFiles, type SketchFiles } from "@p5stage/shared";

import { revisionUrl } from "./live-client";

/** 版の中身を取る。取れなければ (取り消し・通信の失敗・404/503・形が違う) null。 */
export async function loadRevisionFiles(
  sketchId: string,
  revision: string,
  signal?: AbortSignal
): Promise<SketchFiles | null> {
  try {
    const response = await fetch(revisionUrl(sketchId, revision), { signal });
    if (!response.ok) return null;
    const body = (await response.json()) as { files?: unknown };
    // 自分たちのサーバからの応答だが、実行に回る値なので形を確かめる。
    return parseSketchFiles(body.files);
  } catch {
    return null;
  }
}
