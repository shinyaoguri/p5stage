/**
 * 作品の情報 (説明・タグ・AI の関与の申告) を正本 (D1) へ送る処理 (Phase 5 / #85)。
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

import { savingMessages } from "../../lib/i18n/saving";
import { apiMessage, pageLocale } from "../ui/page-locale";
import type { SketchInfo } from "./sketch-info";

const t = savingMessages(pageLocale());

/**
 * 説明とタグを送る。成功なら null、失敗なら理由。
 *
 * AI の関与の申告 (#458 / ADR 0071) は `previous` から変えたときだけ同じ PATCH に載せる。
 * D1 だけを書くので説明・タグと同じ要求で済む。Gist のタイトルファイルへ写すのは、
 * 作品名と同じく呼び出し側が後から `POST .../gist-title` で行う。
 */
export async function saveSketchInfo(
  sketchId: string,
  info: SketchInfo,
  previous: SketchInfo
): Promise<string | null> {
  const body: Record<string, unknown> = {
    description: info.description,
    tags: info.tags,
  };
  if (info.aiInvolvement !== previous.aiInvolvement) {
    body.aiInvolvement = info.aiInvolvement;
  }
  if (info.remixNote !== null && info.remixNote !== previous.remixNote) {
    body.remixNote = info.remixNote;
  }
  let response: Response;
  try {
    response = await fetch(`/api/sketches/${encodeURIComponent(sketchId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    return t.infoOffline;
  }

  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    return apiMessage(body) ?? t.infoFailed;
  }
  return null;
}
