/**
 * 作品を消す操作のクライアント側 (#165 / ADR 0026、#387 / ADR 0060)。
 *
 * 押す入口は 3 つ — 作品ページの作者向けの操作、エディタの「情報」、
 * 凍結した作品のエディタの帯。どれも同じ確認文を出し、同じエンドポイントを叩く。
 */

import { sketchMessages } from "../../lib/i18n/sketch";
import { apiMessage, pageLocale, pagePath } from "../ui/page-locale";
import type { ConfirmOptions } from "../ui/confirm-dialog";

const t = sketchMessages(pageLocale());

/**
 * 削除の確認文。凍結しているかで Gist の行と、消す前にできる一手が変わる。
 *
 * **取り消せないこと**を本文の最初に置き、何が消えるかを全部書く。
 *
 * - 凍結した作品: Gist はもう無い。消す前に「この中身で新しいスケッチを作る」で
 *   持ち出せる (帯のもう一つのボタン。消した後では選べない)
 * - 凍結していない作品: Gist は GitHub に残す (ADR 0060)。p5stage は利用者の GitHub に
 *   手を出さないので、要らなければ自分で消すよう言う。残った Gist から作品を作り直せない
 *   ことも言う (削除済みを示す tombstone の行が Gist を持ち続ける)
 */
export function deleteConfirm(frozen: boolean): ConfirmOptions {
  const points = [t.deletePage, t.deleteStudio];
  if (frozen) {
    points.push(t.deleteGistGone, t.deleteCopyFirst);
  } else {
    points.push(t.deleteGistStays);
  }
  return {
    title: t.deleteTitle,
    body: t.deleteBody,
    points,
    confirmLabel: t.deleteConfirm,
    danger: true,
  };
}

/** 消せなかった理由。利用者に見せる文言にする。 */
export class DeleteSketchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeleteSketchError";
  }
}

/** 消して、次に開くページ (作者のページ) を返す。失敗したら理由を持って投げる。 */
export async function deleteSketch(sketchId: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(`/api/sketches/${encodeURIComponent(sketchId)}`, {
      method: "DELETE",
    });
  } catch {
    throw new DeleteSketchError(t.deleteFailed);
  }

  const body = (await response.json().catch(() => ({}))) as {
    next?: unknown;
  };
  if (!response.ok) {
    throw new DeleteSketchError(apiMessage(body) ?? t.deleteFailed);
  }
  return pagePath(typeof body.next === "string" ? body.next : "/");
}
