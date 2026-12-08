/**
 * 作品の情報 (説明とタグ) を正本 (D1) へ送る処理 (Phase 5 / #85)。
 *
 * どちらも Gist に持たせない。GitHub 側に置き場が無い上、あちらに書けば保存の
 * リクエストが 1 つ増える — 発見のための情報は p5stage が持つ D1 のもの (ADR 0002)。
 *
 * 説明とタグは 1 回の PATCH で送る。更新の API は両方を同時に受け付ける
 * (説明は `parseSketchPatch`、タグは別の表なので API が分けて読む)。
 *
 * 失敗は投げずに**見せる文言**で返す。呼ぶのはダイアログで、その場に出せる形が
 * 都合よい (`SketchInfoPanel.onSave` の契約)。
 */

import type { SketchInfo } from "./sketch-info-panel";

/** 説明とタグを送る。成功なら null、失敗なら理由。 */
export async function saveSketchInfo(
  sketchId: string,
  info: SketchInfo
): Promise<string | null> {
  let response: Response;
  try {
    response = await fetch(`/api/sketches/${encodeURIComponent(sketchId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ description: info.description, tags: info.tags }),
    });
  } catch {
    return "作品の情報を保存できませんでした。接続を確認してください";
  }

  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as {
      message?: string;
    };
    return (
      body.message ?? `作品の情報を保存できませんでした (${response.status})`
    );
  }
  return null;
}
