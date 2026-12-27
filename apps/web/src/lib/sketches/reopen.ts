/**
 * 止まらなくなった作品を、同じタブで開き直す (#586 / ADR 0007 の追記)。
 *
 * 固まったランナーのプロセスは、それを使うページが無くなってしばらくすると片付く。実行 iframe の
 * 無いページ (`/edit/reopen`) へ移り、片付くのを待ってからエディタへ戻す。
 */

import { splitLocale } from "../i18n/locale";
import { LESSON_PARAM, lessonFromUrl, lessonParam } from "../studios/lesson";
import { stageMakeFromUrl, stageMakeQuery } from "../studios/stage-make";
import { SKETCH_PARAM } from "./content";
import { isSketchId } from "./id";
import { REOPEN_PATH } from "./reopen-wait";

/** 保存前の新規の置き場の ID を載せる URL の欄 (ADR 0113 決定 1)。 */
export const DRAFT_PARAM = "draft";

/** 置き場の ID として受け付ける形 (`crypto.randomUUID()` が振る形を含む)。 */
export const DRAFT_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

/**
 * エディタの URL の検索部から、どの作品・下書きか、どの教材を開いているか (#1425)、どの
 * ステージのために書いているか (#1110) を示す欄だけを、
 * 形を確かめて採る。
 */
function slotQuery(search: string): string {
  const from = new URLSearchParams(search);
  const to = new URLSearchParams();
  const sketchId = from.get(SKETCH_PARAM);
  const draftId = from.get(DRAFT_PARAM);
  if (sketchId !== null && isSketchId(sketchId)) {
    to.set(SKETCH_PARAM, sketchId);
  } else if (draftId !== null && DRAFT_ID_PATTERN.test(draftId)) {
    to.set(DRAFT_PARAM, draftId);
  }
  const lesson = lessonFromUrl(search);
  if (lesson !== null) to.set(LESSON_PARAM, lessonParam(lesson));
  const make = stageMakeFromUrl(search);
  const query = [to.toString(), make === null ? "" : stageMakeQuery(make)]
    .filter(Boolean)
    .join("&");
  return query === "" ? "" : `?${query}`;
}

/** エディタから待つページへ移る URL。 */
export function reopenPath(editorSearch: string): string {
  return `${REOPEN_PATH}${slotQuery(editorSearch)}`;
}

/**
 * 待つページから戻る先。**URL は受け取らず、作品と下書きの ID から組み立てる** — 細工した
 * リンクを踏ませても、行き先はいつもこのサイトのエディタになる。
 */
export function reopenTarget(search: string): string {
  return `/edit${slotQuery(search)}`;
}

/** エディタを、待つページから戻って開いたか。 */
export function isReopened(referrer: string, origin: string): boolean {
  if (referrer === "") return false;
  try {
    const url = new URL(referrer);
    return (
      url.origin === origin &&
      splitLocale(url.pathname)?.pathname === REOPEN_PATH
    );
  } catch {
    return false;
  }
}
