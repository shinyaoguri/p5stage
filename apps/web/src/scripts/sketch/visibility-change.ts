/**
 * 作品の公開範囲を後から変える (#165 / ADR 0010 の補足)。
 *
 * 公開範囲は Gist から切り離した。新しい Gist は常に secret で作るので、変えるのは
 * p5stage 側 (D1) だけで済む。**例外は正本が公開の Gist の作品** — 取り込んだ Gist、
 * 他人の公開 Gist のフォーク、以前に作った公開の Gist。GitHub は後から secret に
 * 戻せないので、限定公開にしても GitHub 上では誰でも見られる。それを変える前に言う。
 */

import {
  isModerationHold,
  type ModerationHold,
} from "../../lib/moderation/report";
import type { ListingHold } from "../../lib/sketches/fingerprint";
import { isListingHold, type Visibility } from "../../lib/sketches/sketch";
import { listingHoldReason } from "../../lib/sketches/sketch-about";
import { askConfirm, type ConfirmOptions } from "../ui/confirm-dialog";
import { showToast } from "../ui/toast";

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

/**
 * API の応答の `sketch` から、一覧に載せない理由を読む (#551)。無い・読めないなら null
 * (載せてよい)。持ち主への応答にしか載らないので、他人の作品では常に null。
 */
export function readListingHold(sketch: unknown): ListingHold | null {
  if (typeof sketch !== "object" || sketch === null) return null;
  const value = (sketch as { listingHold?: unknown }).listingHold;
  return isListingHold(value) ? value : null;
}

/**
 * API の応答の `sketch` から、運営の処分を読む (#451 / ADR 0085)。無い・読めないなら null。
 * 持ち主への応答にしか載らない。
 */
export function readModerationHold(sketch: unknown): ModerationHold | null {
  if (typeof sketch !== "object" || sketch === null) return null;
  const value = (sketch as { moderationHold?: unknown }).moderationHold;
  return isModerationHold(value) ? value : null;
}

/** 変える前の確認文。何が起きて、何が起きないかを書く。 */
export function visibilityChangeConfirm(
  next: Visibility,
  gistPublic: boolean | null,
  listingHold: ListingHold | null = null
): ConfirmOptions {
  if (next === "public") {
    // 中身が雛形・派生元のままなら、公開にしても一覧には載らない (#551 / ADR 0084)。
    // 「載ります」と言って載らないと、なぜ出ないのかが分からない。
    const listed =
      listingHold === null
        ? "ギャラリーと検索に載ります"
        : `今の中身のままでは、ギャラリーと検索に載りません (${listingHoldReason(listingHold)})。書き換えて保存すると載ります`;
    return {
      title: "この作品を公開にしますか",
      body: [],
      points: [listed, "いつでも限定公開に戻せます"],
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

/**
 * 確かめてから公開範囲を変え、結果を知らせる (エディタと作品ページの「共有」— #711)。
 * 変わったら true。やめた・失敗したなら false。
 */
export async function changeVisibility(
  sketchId: string,
  next: Visibility,
  gistPublic: boolean | null,
  listingHold: ListingHold | null
): Promise<boolean> {
  const agreed = await askConfirm(
    visibilityChangeConfirm(next, gistPublic, listingHold)
  );
  if (!agreed) return false;
  const failure = await saveVisibility(sketchId, next);
  if (failure !== null) {
    showToast(failure, "error");
    return false;
  }
  showToast(
    next === "public" ? "公開にしました" : "限定公開にしました",
    "success"
  );
  return true;
}
