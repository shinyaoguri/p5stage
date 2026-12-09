/**
 * 作品の公開範囲を後から変える (#165 / ADR 0010 の補足)。
 *
 * 公開範囲は Gist から切り離した。新しい Gist は常に secret で作るので、変えるのは
 * p5stage 側 (D1) だけで済む。**例外は正本が公開の Gist の作品** — 取り込んだ Gist、
 * 他人の公開 Gist のフォーク、以前に作った公開の Gist。GitHub は後から secret に
 * 戻せないので、限定公開にしても GitHub 上では誰でも見られる。それを変える前に言う。
 */

import type { Visibility } from "../../lib/sketches/sketch";
import type { ConfirmOptions } from "../ui/confirm-dialog";

/** 作品の公開範囲と、正本の Gist が公開か。 */
export interface Publicity {
  readonly visibility: Visibility;
  readonly gistPublic: boolean | null;
}

/**
 * API の応答の `sketch` から公開範囲を読む。形が違えば null。
 *
 * 応答の形を信じ切らない (open-sketch.ts の他の項目と同じ扱い)。
 */
export function readPublicity(sketch: unknown): Publicity | null {
  if (typeof sketch !== "object" || sketch === null) return null;
  const source = sketch as { visibility?: unknown; gistPublic?: unknown };
  if (source.visibility !== "public" && source.visibility !== "unlisted") {
    return null;
  }
  return {
    visibility: source.visibility,
    gistPublic:
      typeof source.gistPublic === "boolean" ? source.gistPublic : null,
  };
}

/** 反対側の公開範囲 (メニューは今と違う側へ切り替える 1 項目だけを出す)。 */
export function otherVisibility(current: Visibility): Visibility {
  return current === "public" ? "unlisted" : "public";
}

/** メニューの項目名。押すと何になるかを言う。 */
export function visibilityMenuLabel(current: Visibility): string {
  return current === "public" ? "限定公開にする" : "公開にする";
}

/** 変える前の確認文。何が起きて、何が起きないかを書く。 */
export function visibilityChangeConfirm(
  next: Visibility,
  gistPublic: boolean | null
): ConfirmOptions {
  if (next === "public") {
    return {
      title: "この作品を公開にしますか",
      body: [],
      points: ["ギャラリーと検索に載ります", "いつでも限定公開に戻せます"],
      confirmLabel: "公開にする",
    };
  }
  const points = [
    "ギャラリーと検索から外れます",
    "URL を知っている人は今までどおり見られます (非公開ではありません)",
  ];
  if (gistPublic === true) {
    points.push(
      "GitHub 上の Gist は公開のままです (GitHub の仕様で secret に戻せません)"
    );
  }
  return {
    title: "この作品を限定公開にしますか",
    body: [],
    points,
    confirmLabel: "限定公開にする",
  };
}

/** 公開範囲を送る。成功なら null、失敗なら理由。 */
export async function saveVisibility(
  sketchId: string,
  visibility: Visibility
): Promise<string | null> {
  let response: Response;
  try {
    response = await fetch(`/api/sketches/${encodeURIComponent(sketchId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ visibility }),
    });
  } catch {
    return "公開範囲を変えられませんでした。接続を確認してください";
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as {
      message?: string;
    };
    return (
      body.message ?? `公開範囲を変えられませんでした (${response.status})`
    );
  }
  return null;
}
