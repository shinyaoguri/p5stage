/**
 * スタジオで誰が何を見られ、何をできるか (#207 / #282 / #283)。
 *
 * D1 にも DOM にも触らない純関数。ページと API はここの答えに従うだけにして、
 * **判定の規則を呼び出し側に散らさない** (1 か所でも書き忘れると、非所属者に
 * 限定公開の作品が並ぶ)。
 *
 * 立場 (`role`) の null は「所属していない」(未ログインを含む)。見える範囲が
 * members のスタジオは、非所属者に存在ごと見せない (呼び出し側は 404 に倒す)。
 * unlisted と public のスタジオは非所属者にも見せるが、members の間に出された限定公開の
 * 作品は見せない (ADR 0043 の決定 6 — 作者の知らないうちに外へ出さない)。public は
 * 誰が見られるかが unlisted と同じで、一覧に載るかだけが違う (ADR 0115)。
 */

import type { ModerationHold } from "../moderation/report";
import type { Visibility } from "../sketches/sketch";
import type {
  EntryKind,
  JoinPolicy,
  StudioCollection,
  StudioRole,
  StudioVisibility,
} from "./studio";

/**
 * スタジオページを見られるか。所属者は常に (受付を閉じたスタジオも読める)。
 * 非所属者は見える範囲が members 以外 (unlisted・public) のとき。
 */
export function canViewStudio(
  role: StudioRole | null,
  visibility: StudioVisibility
): boolean {
  return role !== null || isOutward(visibility);
}

/**
 * 外に開いた範囲か (unlisted・public)。URL を知る人なら所属していなくても見られる。
 * 一覧に載るのは public だけ (`isListedVisibility`)。
 */
export function isOutward(visibility: StudioVisibility): boolean {
  return visibility !== "members";
}

/** スタジオの一覧・トップの棚・検索に載る範囲か (ADR 0115)。 */
export function isListedVisibility(visibility: StudioVisibility): boolean {
  return visibility === "public";
}

/**
 * 出された作品の行を見せるか。所属者には全部。
 *
 * 非所属者には、公開作品の行と、外に開いた後に出された (`exposed`) 行だけ。
 * members の間に出された限定公開の作品は、後から範囲を広げても見せない。
 * 作者が出し直せば、そのときの範囲で `exposed` が記録し直される。
 */
export function isEntryVisible(
  role: StudioRole | null,
  exposed: boolean,
  sketchVisibility: Visibility
): boolean {
  return role !== null || sketchVisibility === "public" || exposed;
}

/** 出された作品の行のうち、見せるかの判定に要るところ。 */
export interface ShownEntry {
  readonly kind: EntryKind;
  readonly addedBy: number;
  readonly exposed: boolean;
  readonly sketchVisibility: Visibility;
}

/**
 * コレクションの中で、出された作品の行を見せるか (#273 / ADR 0055 の決定 2)。
 *
 * 主催だけのコレクション (`hostsOnly`) では、メンバーが出した作品 (entry) を主催と
 * 出した本人にだけ見せる。ほかのメンバーにも非所属者にも、公開の作品や外に開いた後に
 * 出された作品 (`exposed`) でも見せない — **主催だけの設定を `exposed` より先に立てる**。
 * 主催のピックは主催自身が置くものなので隠さない (見せたくなければ置かない)。
 *
 * 残りは今の規則 (`isEntryVisible`) に従う。
 */
export function isEntryShown(
  role: StudioRole | null,
  viewerId: number | null,
  hostsOnly: boolean,
  entry: ShownEntry
): boolean {
  if (
    hostsOnly &&
    entry.kind === "entry" &&
    role !== "host" &&
    (role === null || entry.addedBy !== viewerId)
  ) {
    return false;
  }
  return isEntryVisible(role, entry.exposed, entry.sketchVisibility);
}

/**
 * スタジオに出した行に「コードを隠す」を付けられるか (#273 / ADR 0055 の決定 3)。
 * 主催のピック (出題) で、作品が限定公開のときだけ — 公開の作品はフィードからコードが
 * 見えるので、隠しても意味が無い。
 */
export function canHideCode(
  kind: EntryKind,
  sketchVisibility: Visibility
): boolean {
  return kind === "pick" && sketchVisibility === "unlisted";
}

/**
 * スタジオのページで、その行のコードを隠すか。置いた後に作品が公開になったら隠さない
 * (フィードからコードが見えるのに隠すと、隠せていると誤解させる)。
 */
export function isCodeHidden(
  hideCode: boolean,
  sketchVisibility: Visibility
): boolean {
  return hideCode && sketchVisibility !== "public";
}

/**
 * 出された作品の印 (#533 / ADR 0093) を見せるか。主催には常に (審査の途中を確かめる)。
 * ほかの人には、主催が結果を発表した後だけ — 発表の前は印も並び順も出さない
 * (並びを変えるだけでも結果が漏れる)。
 */
export function awardsShown(
  role: StudioRole | null,
  resultsPublishedAt: number | null
): boolean {
  return role === "host" || resultsPublishedAt !== null;
}

/**
 * その行に印を付けられるか (#533 / ADR 0093)。主催が、メンバーの出した行 (entry) にだけ。
 * ピックは応募ではないので受賞の意味を持たせない (表の CHECK でも守る)。
 */
export function canAward(role: StudioRole | null, kind: EntryKind): boolean {
  return role === "host" && kind === "entry";
}

/** 作品を出した時点の見える範囲から、外に出ることを承知で出したか (`exposed`) を決める。 */
export function entryExposure(visibility: StudioVisibility): boolean {
  return isOutward(visibility);
}

/** ページの「参加する」で参加できるかの判定に要る、スタジオの状態。 */
export interface OpenJoinTarget {
  readonly visibility: StudioVisibility;
  readonly joinPolicy: JoinPolicy;
  readonly archivedAt: number | null;
  readonly moderationHold: ModerationHold | null;
}

/**
 * 招待 URL なしで、ページの「参加する」から参加できるか (ADR 0043 の決定 7)。
 *
 * 未所属で、スタジオが members 以外 (unlisted・public) かつ open で、受付中で、運営が参加を止めていない
 * (`joinStopped`) とき。ログインしているかは呼び出し側が見る (未ログインならログインを挟む)。
 */
export function canJoinOpen(
  role: StudioRole | null,
  studio: OpenJoinTarget
): boolean {
  return (
    role === null &&
    isOutward(studio.visibility) &&
    studio.joinPolicy === "open" &&
    studio.archivedAt === null &&
    !joinStopped(studio.moderationHold)
  );
}

/**
 * 運営の処分で新しい参加 (招待 URL と「参加する」の両方) を止めているか (#529)。止めるのは
 * 運営が制限した (`hidden`) ときだけ。通報がたまって仮に外している (`pending`) 間は一覧から
 * 外すだけで、参加は止めない — 授業のスタジオで少数の所属者が通報を重ねても、授業を
 * 止めないため。今いる所属者はそのまま。
 *
 * ストアの `joinByInviteToken` / `joinOpenStudio` は同じ規則を INSERT の条件に持つ。
 */
export function joinStopped(hold: ModerationHold | null): boolean {
  return hold === "hidden";
}

/**
 * スタジオとコレクションの説明文 (Markdown・画像・動画・外部の埋め込み — ADR 0056) を
 * ページに描くか (#529)。運営が制限した (`hidden`) スタジオでは**誰に対しても**描かない
 * (主催も)。説明文で外へ誘導する悪用を止めるため。主催は編集の欄で原文を見られる。
 * `pending` では伏せない (`joinStopped` と同じ理由)。
 */
export function studioDescriptionsShown(hold: ModerationHold | null): boolean {
  return hold !== "hidden";
}

/**
 * 範囲を広げるときに主催へ示すこと (ADR 0115 の決定 1)。
 *
 * - `outward` — members から外に開く。これから出される作品が外から見えるようになること、
 *   これまでの限定公開の作品は外から見えないままであることを示す (public へ一度に広げる
 *   ときは、一覧に載ることも添える)
 * - `listed` — unlisted から public へ。一覧・トップの棚・検索に載り、誰でも見つけられる
 *   ようになることを示す (外から見える作品は変わらない)
 * - `null` — 広げない (同じか狭める)
 */
export type Widening = "outward" | "listed";

export function widening(
  from: StudioVisibility,
  to: StudioVisibility
): Widening | null {
  if (!isOutward(from) && isOutward(to)) return "outward";
  if (!isListedVisibility(from) && isListedVisibility(to)) return "listed";
  return null;
}

/**
 * 見える範囲を広げる操作か (`widening` が null でない)。広げるときは送る前に主催に確かめる。
 */
export function isWidening(
  from: StudioVisibility,
  to: StudioVisibility
): boolean {
  return widening(from, to) !== null;
}

/** スタジオの編集・コレクションの作成・招待 URL の再発行ができるか。主催だけ。 */
export function canManageStudio(role: StudioRole | null): boolean {
  return role === "host";
}

/** 主催を足す (`promote`)・外す (`demote`) 操作 (#271)。 */
export type HostChange = "promote" | "demote";

/** 主催の変更の判定に要る、ある人のスタジオでの立場。 */
export interface StudioPerson {
  readonly userId: number;
  /** 所属していなければ null。 */
  readonly role: StudioRole | null;
  /** スタジオの作成者 (`studios.owner_id`) か。 */
  readonly isOwner: boolean;
}

/**
 * `actor` が `target` の主催の立場を変えられるか (#271 の決めたこと)。
 *
 * - **主催にする** (`promote`) のは作成者だけ。対象はメンバー。主催用の招待 URL は無く、
 *   共同主催はメンバーからの昇格でだけ迎える
 * - **主催から外す** (`demote`) のは作成者か、対象の本人 (降りる)。対象は作成者でない主催。
 *   作成者は誰からも (自分からも) 外されない
 * - 外しても降りても所属は残り、メンバーに戻る
 *
 * ストアの `changeHostRole` は同じ規則を SQL の条件に持つ (判定と書き込みの間に
 * 立場が変わっても、書き込みの側で断る)。
 */
export function canChangeHost(
  change: HostChange,
  actor: StudioPerson,
  target: StudioPerson
): boolean {
  if (actor.role === null || target.role === null) return false;
  if (change === "promote") {
    return actor.isOwner && actor.role === "host" && target.role === "member";
  }
  if (target.role !== "host" || target.isOwner) return false;
  return (
    (actor.isOwner && actor.role === "host") || actor.userId === target.userId
  );
}

/** 主催の立場を変えるボタン (設定ページの「主催」「メンバー」の欄 — ADR 0063 の追記)。 */
export type HostAction = "promote" | "remove" | "stepDown";

/** 主催の立場を変えるボタンの文言。確かめのダイアログの押すボタンも同じ言葉にする。 */
export const HOST_ACTION_LABELS: Record<HostAction, string> = {
  promote: "主催にする",
  remove: "主催から外す",
  stepDown: "主催を降りる",
};

/**
 * 見ている人 (`viewer`) に、`member` の行で出すボタン。
 * 外すのが本人なら「主催を降りる」、作成者なら「主催から外す」。
 */
export function hostActions(
  viewer: StudioPerson | null,
  member: StudioPerson
): HostAction[] {
  if (viewer === null) return [];
  if (canChangeHost("promote", viewer, member)) return ["promote"];
  if (canChangeHost("demote", viewer, member)) {
    return [viewer.userId === member.userId ? "stepDown" : "remove"];
  }
  return [];
}

/**
 * `actor` がスタジオを削除できるか (#364)。作成者だけ (#271 で作成者にだけ残した権限)。
 * 共同主催は消せない。ストアの `deleteStudio` は同じ規則を SQL の条件に持つ。
 */
export function canDeleteStudio(actor: StudioPerson | null): boolean {
  return actor !== null && actor.isOwner && actor.role === "host";
}

/**
 * `actor` が `target` を名簿から外せるか (#364 / ADR 0072)。
 *
 * - 外すのは主催 (作成者・共同主催とも)
 * - 対象はメンバーだけ。共同主催を外すには、作成者が先に主催から外す (#271) — 主催どうしで
 *   外し合えないようにする
 * - 作成者と自分自身は外せない
 *
 * ストアの `removeMember` は同じ規則を SQL の条件に持つ。
 */
export function canRemoveMember(
  actor: StudioPerson | null,
  target: StudioPerson
): boolean {
  if (actor === null || actor.role !== "host") return false;
  return (
    target.role === "member" &&
    !target.isOwner &&
    target.userId !== actor.userId
  );
}

/**
 * 外した人をメンバーに戻せるか。主催なら誰でも (外すのと同じ立場)。外した人は招待 URL から
 * 戻れないので、戻すのは主催の操作に限る (#364 の決定 4)。
 */
export function canRestoreMember(actor: StudioPerson | null): boolean {
  return actor !== null && actor.role === "host";
}

/**
 * コレクションの受付の窓 (#530 / ADR 0089)。開始と締切はどちらも任意。
 * `closeAtDeadline` がオンのときだけ、締切の後に受付を止める (既定は止めない — ADR 0035 の決定 4)。
 */
export interface ReceivingWindow {
  readonly opensAt: number | null;
  readonly deadlineAt: number | null;
  readonly closeAtDeadline: boolean;
}

/**
 * メンバーが作品を出せる時期か。
 *
 * - `before_open` 受付の開始より前。コレクションは見えるが、まだ出せない
 * - `open` 受付中 (締切を過ぎても、止めない設定なら受付中で、締切後の印が付く)
 * - `closed` 締切で受付を止める設定で、締切を過ぎた
 */
export type ReceivingState = "before_open" | "open" | "closed";

/**
 * 今が受付のどの時期か。**開始ちょうどは受付中、締切ちょうどは間に合った扱い**
 * (`isAfterDeadline` と同じ境界)。締切が無ければ、止める指定があっても止まらない。
 *
 * 主催のピックはこの時期に縛られない (出した作品ではない)。縛るかは呼び出し側
 * (`canAddEntry` / `canWithdraw`) が立場で決める。
 */
export function receivingState(
  window: ReceivingWindow,
  now: number
): ReceivingState {
  if (window.opensAt !== null && now < window.opensAt) return "before_open";
  if (window.closeAtDeadline && isAfterDeadline(now, window.deadlineAt)) {
    return "closed";
  }
  return "open";
}

/** 作品を出せるかの判定に要る、出し先の状態。 */
export interface EntryTarget {
  readonly studioArchivedAt: number | null;
  readonly collectionDraft: boolean;
  /** 今が受付のどの時期か (`receivingState`)。メンバーにだけ効く。 */
  readonly receiving: ReceivingState;
  /** 1 人が出せる作品の数の上限 (#531)。null は無制限。 */
  readonly entryLimit: number | null;
  /** 出す人がこのコレクションに出している作品 (entry) の数。主催のピックは数えない。 */
  readonly ownEntries: number;
  /** 公開作品だけを受け付けるか (#532)。メンバーの応募にだけ効く。 */
  readonly publicOnly: boolean;
}

/** 作品を出せるかの判定に要る、作品の状態。 */
export interface EntrySketch {
  readonly ownerId: number;
  /** 出す版。保存前の作品は null。 */
  readonly currentRevision: string | null;
  /** この作品をもうこのコレクションに出しているか (出し直しは上限に数えない — #531)。 */
  readonly entered: boolean;
  /** 作品の公開範囲。公開作品だけのコレクション (#532) で見る。 */
  readonly visibility: Visibility;
}

export type EntryDecision =
  | { readonly allowed: true; readonly kind: EntryKind }
  | {
      readonly allowed: false;
      readonly reason:
        | "not_member"
        | "archived"
        | "not_visible"
        | "not_open"
        | "closed"
        | "limit_reached"
        | "not_public"
        | "not_owner"
        | "not_saved";
    };

/**
 * 作品をコレクションに出せるか。出せるなら、何として置くか。
 *
 * - 所属者だけ。受付を閉じたスタジオには出せない
 * - メンバーは自分の作品だけを entry として出す。準備中のコレクションは
 *   メンバーには存在しないので出せない
 * - 主催は誰の作品でも pick として置ける (自分の作品もピックになる)
 * - メンバーは受付の開始より前 (`not_open`) と、締切で受付を止めたコレクションの締切後
 *   (`closed`) には出せない (#530)。主催のピックは時期に縛られない
 * - 保存前の作品は出せない (版が無いと「何を出したか」を残せない)
 * - メンバーは 1 人が出せる数の上限 (#531) に達していたら新しい作品を出せない
 *   (`limit_reached`)。出している作品の出し直しは数えない。主催のピックは数えも縛りもしない
 * - 公開作品だけのコレクション (#532) には、メンバーは限定公開の作品を出せない (`not_public`。
 *   出し直しも)。主催のピックは縛らない
 *
 * 締切で止めない (既定の) コレクションでは締切を見ない。締切後も受けて、締切後の目印で
 * 示す (`isAfterDeadline`)。
 */
export function canAddEntry(
  role: StudioRole | null,
  viewerId: number,
  target: EntryTarget,
  sketch: EntrySketch
): EntryDecision {
  if (role === null) return { allowed: false, reason: "not_member" };
  if (target.studioArchivedAt !== null) {
    return { allowed: false, reason: "archived" };
  }
  if (!isCollectionVisible(role, target.collectionDraft)) {
    return { allowed: false, reason: "not_visible" };
  }
  if (role === "member" && target.receiving === "before_open") {
    return { allowed: false, reason: "not_open" };
  }
  if (role === "member" && target.receiving === "closed") {
    return { allowed: false, reason: "closed" };
  }
  if (role === "member" && sketch.ownerId !== viewerId) {
    return { allowed: false, reason: "not_owner" };
  }
  if (sketch.currentRevision === null) {
    return { allowed: false, reason: "not_saved" };
  }
  if (publicOnlyBlocks(kind(role), target.publicOnly, sketch.visibility)) {
    return { allowed: false, reason: "not_public" };
  }
  if (
    role === "member" &&
    !sketch.entered &&
    entryLimitReached(target.entryLimit, target.ownEntries)
  ) {
    return { allowed: false, reason: "limit_reached" };
  }
  return { allowed: true, kind: kind(role) };
}

/** その立場で出すと何として置かれるか。主催は自分の作品でもピック。 */
function kind(role: StudioRole): EntryKind {
  return role === "host" ? "pick" : "entry";
}

/**
 * 公開作品だけのコレクションが、その作品を止めるか (#532 / ADR 0092)。止めるのはメンバーの
 * 応募 (`entry`) で、作品が限定公開のときだけ。主催のピックは応募ではないので縛らない。
 *
 * 確かめるのは出す (出し直す) ときだけ。出した後に作者が限定公開へ戻しても、行は残す。
 */
export function publicOnlyBlocks(
  kind: EntryKind,
  publicOnly: boolean,
  visibility: Visibility
): boolean {
  return kind === "entry" && publicOnly && visibility !== "public";
}

/**
 * 1 人が出せる作品の数の上限に達しているか (#531 / ADR 0091)。**上限ちょうどで達した扱い**
 * (もう 1 つは出せない)。上限なし (null) は達しない。上限を後から下げて超えている場合も
 * 「達している」で、新しく出すのだけを断る (出したものは残す)。
 */
export function entryLimitReached(
  limit: number | null,
  ownEntries: number
): boolean {
  return limit !== null && ownEntries >= limit;
}

/**
 * 出した作品を取り下げられるか。
 *
 * メンバーは自分が出したものだけ、主催は誰のものでも外せる。受付を閉じたスタジオでは
 * 出せないのと同じく外せない (集まりの記録として固まっている)。
 *
 * 締切で受付を止めたコレクションの締切後 (`closed`) は、メンバーは取り下げられない —
 * 応募の集まりを締切で固める (#530)。主催は外せる (応募者の頼みや規約違反に応じる経路)。
 * 受付前 (`before_open`) は取り下げられる (開始を後から先へ動かしたときに出ていた作品)。
 */
export function canWithdraw(
  role: StudioRole | null,
  viewerId: number,
  studioArchivedAt: number | null,
  addedBy: number,
  receiving: ReceivingState
): boolean {
  if (role === null || studioArchivedAt !== null) return false;
  if (role === "host") return true;
  return addedBy === viewerId && receiving !== "closed";
}

/**
 * 締切の後に出された作品か。締切ちょうどは間に合った扱い、締切なしは遅れようがない。
 *
 * 保存せずに読むたびに求める。締切を後から動かしても目印が付け直される。
 */
export function isAfterDeadline(
  addedAt: number,
  deadlineAt: number | null
): boolean {
  return deadlineAt !== null && addedAt > deadlineAt;
}

function isCollectionVisible(role: StudioRole, draft: boolean): boolean {
  return !draft || role === "host";
}

/**
 * その立場に見えるコレクションだけを残す。並びは保つ。
 *
 * 準備中 (draft) は主催にだけ。非所属者には、見られるスタジオ (unlisted・public) なら
 * メンバーと同じく準備中以外を、見られないスタジオなら何も見せない。
 */
export function visibleCollections<T extends Pick<StudioCollection, "draft">>(
  role: StudioRole | null,
  visibility: StudioVisibility,
  collections: readonly T[]
): T[] {
  if (!canViewStudio(role, visibility)) return [];
  return collections.filter(
    (collection) => !collection.draft || role === "host"
  );
}

// --- スタジオの中だけの名前 (#538 / ADR 0082) ----------------------------------

/**
 * 名乗った名前を見せるか。**そのスタジオの所属者 (主催とメンバー) にだけ**見せる
 * (ADR 0082 の決定 2)。`unlisted` のスタジオを URL で見た人・ログインしていない人は
 * 所属していないので見せない。名前はスタジオの外 (作品ページ・一覧・API) には出さない。
 */
export function memberNamesVisible(viewerRole: StudioRole | null): boolean {
  return viewerRole !== null;
}

/**
 * 名簿・進み具合・系譜に出す人の呼び方。名前があれば「名前 @login」、無ければ「@login」。
 * 名前だけを出す箇所を作らない (ADR 0082 の決定 3 — 他人の名を名乗っても login で見分ける)。
 */
export function memberLabel(login: string, displayName: string | null): string {
  return displayName === null ? `@${login}` : `${displayName} @${login}`;
}
