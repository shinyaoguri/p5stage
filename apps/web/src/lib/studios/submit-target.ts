/**
 * エディタから作品を出すときの、出し先の候補 (#277 / ADR 0059)。
 *
 * D1 にも DOM にも触らない純関数。候補の行 (所属するスタジオの、受付中のコレクション) は
 * ストアの `listSubmitTargets` が引き、ここは「その作品をそこへ出しているか」と並べ方を
 * 決める。
 *
 * 出した版は固定で、出し直しは明示の操作にする (#277 の決定 2)。出した後に保存し直したら
 * `stale` として示し、「出し直す」で版を進める。
 */

import type { Visibility } from "../sketches/sketch";
import type { Locale } from "../i18n/locale";
import { submitMessages } from "../i18n/submit";
import { formatDateTime } from "../time/date-time";

import {
  entryLimitReached,
  isAfterDeadline,
  publicOnlyBlocks,
  receivingState,
  type ReceivingState,
} from "./access";
import type { EntryKind, StudioRole, StudioVisibility } from "./studio";

/** その作品がコレクションに置かれている行。無ければ null。 */
export interface ExistingEntry {
  readonly kind: EntryKind;
  readonly addedRevision: string;
  readonly addedAt: number;
}

/** 出し先の候補 1 件 (コレクション 1 つ)。ストアが返す形。 */
export interface SubmitTargetRow {
  readonly studioId: string;
  readonly studioTitle: string;
  readonly studioVisibility: StudioVisibility;
  /** 主催が Gist をまとめて取得できるスタジオか (#446)。出す欄で告知する。 */
  readonly studioGistClone: boolean;
  readonly role: StudioRole;
  /** スタジオに参加した時刻。スタジオの並び (新しい順) に使う。 */
  readonly joinedAt: number;
  readonly collectionId: string;
  readonly collectionTitle: string;
  readonly position: number;
  readonly deadlineAt: number | null;
  /** 受付の開始 (#530)。 */
  readonly opensAt: number | null;
  /** 締切で受付を止めるか (#530)。 */
  readonly closeAtDeadline: boolean;
  /** 1 人が出せる作品の数の上限 (#531)。null は無制限。 */
  readonly entryLimit: number | null;
  /** このコレクションに自分が出している作品 (entry) の数。 */
  readonly ownEntries: number;
  /** 公開作品だけを受け付けるか (#532)。 */
  readonly publicOnly: boolean;
  /** 作業中を見せ合うか (#859)。 */
  readonly shareWork: boolean;
  /** 映すステージの名前。映さない回なら null (#1111)。映せるのは公開中だけだと告知する。 */
  readonly stageName: string | null;
  readonly draft: boolean;
  readonly hostsOnly: boolean;
  readonly existing: ExistingEntry | null;
}

/**
 * その作品とコレクションの関係。
 *
 * - `none` まだ出していない
 * - `submitted` 出していて、出した版が今の版
 * - `stale` 出しているが、出した版より新しい保存がある (出し直せる)
 * - `conflict` 別の種類で置かれている (主催が置いたピックを、メンバーが出し直すなど)。
 *   API は種類の違う置き直しを 409 で断るので、選ばせない
 */
export type SubmitTargetState = "none" | "submitted" | "stale" | "conflict";

/**
 * その立場で出すと何として置かれるか。`canAddEntry` と同じ規則 (主催は自分の作品でも
 * ピックになる)。
 */
export function submitKind(role: StudioRole): EntryKind {
  return role === "host" ? "pick" : "entry";
}

/**
 * 作品の今の版 (`currentRevision`。保存前なら null) から、コレクションとの関係を決める。
 *
 * 保存前の作品は行を持たないので、行があって版が無いことは起きない。起きたら
 * 「提出済み」とだけ言う (新しいかどうかは比べられない)。
 */
export function submitTargetState(
  role: StudioRole,
  existing: ExistingEntry | null,
  currentRevision: string | null
): SubmitTargetState {
  if (existing === null) return "none";
  if (existing.kind !== submitKind(role)) return "conflict";
  if (currentRevision === null || existing.addedRevision === currentRevision) {
    return "submitted";
  }
  return "stale";
}

/**
 * 送る操作。押せなければ null (今の版を出している・種類が違う)。
 *
 * `hasUnsavedChanges` はエディタに保存していない変更があるか。あれば出す前に保存して
 * 版が進むので、今の版を出していても出し直せる (#277 の決定 1)。
 */
export function submitAction(
  state: SubmitTargetState,
  hasUnsavedChanges: boolean
): "submit" | "resubmit" | null {
  switch (state) {
    case "none":
      return "submit";
    case "stale":
      return "resubmit";
    case "submitted":
      return hasUnsavedChanges ? "resubmit" : null;
    case "conflict":
      return null;
  }
}

/** 画面に並べるコレクション 1 つ。 */
export interface SubmitTarget {
  readonly id: string;
  readonly title: string;
  readonly deadlineAt: number | null;
  /** 今出すと締切後になるか。締切ちょうどは間に合った扱い (`isAfterDeadline`)。 */
  readonly pastDeadline: boolean;
  /** 受付の開始 (#530)。受付前の候補に「いつから」を添える。 */
  readonly opensAt: number | null;
  /**
   * 今が受付のどの時期か (#530 / `receivingState`)。メンバーは `open` のときだけ出せる。
   * 主催のピックは縛られない (`canAddEntry`)。
   */
  readonly receiving: ReceivingState;
  /** 1 人が出せる作品の数の上限 (#531)。null は無制限。 */
  readonly entryLimit: number | null;
  /**
   * 自分の数が上限に達しているか (`entryLimitReached`)。達していればメンバーは新しい作品を
   * 出せない (出している作品の出し直しはできる)。主催のピックは数えない。
   */
  readonly limitReached: boolean;
  /** 公開作品だけを受け付けるか (#532)。メンバーは限定公開の作品を出せない。 */
  readonly publicOnly: boolean;
  /**
   * 作業中を見せ合うか (#859 / ADR 0131)。メンバーとして出すとき、出すと所属者に
   * 見えるようになることを告知する (`SHARE_WORK_SUBMIT_NOTICE`)。
   */
  readonly shareWork: boolean;
  /** 映すステージの名前。映さない回なら null (#1111)。映せるのは公開中だけだと告知する。 */
  readonly stageName: string | null;
  readonly draft: boolean;
  readonly hostsOnly: boolean;
  readonly state: SubmitTargetState;
  /** 出した時刻 (出していれば)。 */
  readonly addedAt: number | null;
}

/** 画面に並べるスタジオ 1 つ。 */
export interface SubmitTargetStudio {
  readonly id: string;
  readonly title: string;
  readonly visibility: StudioVisibility;
  /**
   * 主催がメンバーの作品の Gist をまとめて取得できるスタジオか (#446 / ADR 0087)。
   * メンバーとして出すときに告知する。
   */
  readonly gistClone: boolean;
  readonly role: StudioRole;
  /** 出すと何として置かれるか。主催ならピック。 */
  readonly kind: EntryKind;
  readonly collections: readonly SubmitTarget[];
}

/**
 * 候補の行を、スタジオごとにまとめる。
 *
 * スタジオは参加した新しい順 (同時刻は ID の大きい順。`/studios` の並びと同じ)、
 * コレクションはスタジオの中の並び順。
 */
export function groupSubmitTargets(
  rows: readonly SubmitTargetRow[],
  currentRevision: string | null,
  now: number
): SubmitTargetStudio[] {
  const studios = new Map<
    string,
    { head: SubmitTargetRow; rows: SubmitTargetRow[] }
  >();
  for (const row of rows) {
    const group = studios.get(row.studioId);
    if (group === undefined)
      studios.set(row.studioId, { head: row, rows: [row] });
    else group.rows.push(row);
  }

  return [...studios.values()]
    .sort(
      (a, b) =>
        b.head.joinedAt - a.head.joinedAt ||
        (a.head.studioId < b.head.studioId ? 1 : -1)
    )
    .map(({ head, rows: group }) => ({
      id: head.studioId,
      title: head.studioTitle,
      visibility: head.studioVisibility,
      gistClone: head.studioGistClone,
      role: head.role,
      kind: submitKind(head.role),
      collections: [...group]
        .sort(
          (a, b) =>
            a.position - b.position ||
            (a.collectionId < b.collectionId ? -1 : 1)
        )
        .map((row) => ({
          id: row.collectionId,
          title: row.collectionTitle,
          deadlineAt: row.deadlineAt,
          pastDeadline: isAfterDeadline(now, row.deadlineAt),
          opensAt: row.opensAt,
          receiving: receivingState(row, now),
          entryLimit: row.entryLimit,
          limitReached: entryLimitReached(row.entryLimit, row.ownEntries),
          publicOnly: row.publicOnly,
          shareWork: row.shareWork,
          stageName: row.stageName,
          draft: row.draft,
          hostsOnly: row.hostsOnly,
          state: submitTargetState(row.role, row.existing, currentRevision),
          addedAt: row.existing?.addedAt ?? null,
        })),
    }));
}

/**
 * 作品とコレクションの関係を言う添え書き。出していなければ空。
 *
 * エディタの出すダイアログ (コレクションを選ぶ) とスタジオのページの出すダイアログ
 * (作品を選ぶ) で同じ言葉にする (#397 / ADR 0086)。`kind` はいま出すと何として
 * 置かれるか (`submitKind`)。受け付けた作品は、Gist に届いたかによらず「提出済み」と言う
 * (#1188)。
 */
export function submitStateNote(
  kind: EntryKind,
  state: SubmitTargetState,
  locale: Locale
): string {
  const t = submitMessages(locale);
  const placed = kind === "pick" ? t.placed : t.submitted;
  switch (state) {
    case "none":
      return "";
    case "submitted":
      return placed;
    case "stale":
      return t.stale(placed);
    case "conflict":
      return kind === "pick" ? t.conflictPick : t.conflictEntry;
  }
}

/** 送るボタンの文言。押せないとき (`action` が null) は今の状態を言う。 */
export function submitActionLabel(
  kind: EntryKind,
  action: "submit" | "resubmit" | null,
  locale: Locale
): string {
  const t = submitMessages(locale);
  const pick = kind === "pick";
  switch (action) {
    case "resubmit":
      return pick ? t.replace : t.resubmit;
    case "submit":
      return pick ? t.place : t.submit;
    case null:
      return pick ? t.placed : t.submitted;
  }
}

/**
 * メンバーが今そのコレクションへ出せない理由 (#530 / ADR 0089)。出せるなら空。
 * 主催のピックは受付の時期に縛られないので、いつも空。受付前なら、閲覧者の時刻帯
 * (`timeZone`) でいつからかを添える。
 */
export function receivingNote(
  kind: EntryKind,
  receiving: ReceivingState,
  opensAt: number | null,
  timeZone: string,
  locale: Locale
): string {
  if (kind === "pick") return "";
  const t = submitMessages(locale);
  switch (receiving) {
    case "open":
      return "";
    case "before_open":
      return opensAt === null
        ? t.beforeOpen
        : t.opensAt(formatDateTime(opensAt, timeZone, locale));
    case "closed":
      return t.closed;
  }
}

/**
 * 1 人が出せる作品の数の上限の添え書き (#531 / ADR 0091)。上限が無ければ空。
 *
 * 上限に達したメンバーが新しく出す (`state` が `none`) ときは、取り下げてから出すよう言う
 * (差し替えは「取り下げ → 出す」の 2 手 — 出すダイアログでは差し替え先を選ばせない)。
 * 出している作品の出し直しは数えないので、上限だけを言う必要も無く空にする。主催のピックは
 * 数えないので、いつも空。
 */
export function limitNote(
  kind: EntryKind,
  state: SubmitTargetState,
  entryLimit: number | null,
  limitReached: boolean,
  locale: Locale
): string {
  if (kind === "pick" || entryLimit === null || state !== "none") return "";
  const t = submitMessages(locale);
  return limitReached ? t.limitReached(entryLimit) : t.limit(entryLimit);
}

/**
 * 公開作品だけのコレクションの添え書き (#532 / ADR 0092)。条件が無ければ空。
 *
 * 作品が限定公開でメンバーが出すなら、止まることと公開に切り替えれば出せることを言う
 * (`publicOnlyBlocks`)。公開の作品なら条件だけを言う。主催のピックは縛らないので空。
 */
export function publicOnlyNote(
  kind: EntryKind,
  publicOnly: boolean,
  visibility: Visibility,
  locale: Locale
): string {
  if (kind === "pick" || !publicOnly) return "";
  const t = submitMessages(locale);
  return publicOnlyBlocks(kind, publicOnly, visibility)
    ? t.publicOnlyBlocked
    : t.publicOnly;
}
