/**
 * スタジオを、この環境のこの人に提供しているか (#1172 / ADR 1135・1145)。
 *
 * 所属・主催の権限・見える範囲の検査 (`access.ts` と `store.ts` の条件) に**足す**条件で、
 * 置き換えない。スタジオを引く前に確かめるので、断るときにスタジオの有無は漏れない。
 */

import { jsonError } from "../http/api";
import { canUseOperation, type StudioOperation } from "../release/access";
import { currentSession } from "../session/context";
import type { ActiveSession } from "../session/store";
import type { StudioAccessInput } from "./studio";

/**
 * ページの判定。`browse` が偽ならページごと 404 にする。`host` は主催の操作を提供して
 * いるかで、主催かどうかではない (呼び出し側で `canManageStudio` と掛け合わせる)。
 */
export async function studioAccess(request: Request) {
  const session = await currentSession(request, Date.now());
  return {
    session,
    browse: canUseOperation(request, session, { kind: "studio.view" }),
    host: canUseOperation(request, session, { kind: "studio.host" }),
  };
}

/** API の判定。提供していない操作なら 403 の応答を返す。`requireSession` の直後に呼ぶ。 */
export function studioUnavailable(
  request: Request,
  session: ActiveSession,
  kind: StudioOperation
): Response | null {
  if (canUseOperation(request, session, { kind })) return null;
  const closed = !canUseOperation(request, session, { kind: "studio.view" });
  return jsonError(
    403,
    "studio_unavailable",
    closed
      ? "この環境ではスタジオを使えません。自分の作品は、作品ページとエディタから見られます"
      : "この環境ではスタジオの開設と変更ができません。メンバーを外す・受付を閉じる・削除するは使えます"
  );
}

/** `PATCH /api/studios/:id` で変える項目。送られていないものは null (`nameHint` は別に持つ)。 */
export interface StudioChanges {
  readonly access: StudioAccessInput | null;
  readonly archived: boolean | null;
  readonly gistClone: boolean | null;
  /** 狭めることのない項目 (情報の編集・名前の入力例・招待 URL の作り直し) を含むか。 */
  readonly other: boolean;
}

/**
 * 送られた変更が、狭める向きだけか。1 つでも広げる・書き換える項目があれば偽。
 *
 * 範囲は今の値と比べず、最も狭い `members` への変更だけを狭めるとみなす (参加の仕方は
 * `parseStudioAccessInput` が招待だけに縛る)。
 */
export function onlyCloses(changes: StudioChanges): boolean {
  return (
    !changes.other &&
    changes.archived !== false &&
    changes.gistClone !== true &&
    (changes.access === null || changes.access.visibility === "members")
  );
}
