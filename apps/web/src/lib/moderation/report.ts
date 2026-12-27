/**
 * 作品とスタジオの通報と運営の処分 (#451 / #529 / ADR 0085) の純ロジック。
 *
 * D1 に触らない (`store.ts` が書く)。作品ページ・スタジオのページのダイアログ・通報の
 * API・管理画面が同じ理由の並びと検証を使う。
 */

import type { Locale } from "../i18n/locale";
import { studioMessages } from "../i18n/studio";
import { sketchMessages } from "../i18n/sketch";

/** 通報の対象の種類 (`reports.target_type`)。`collection` は個人のコレクション (#1540)。 */
export type ReportTarget = "sketch" | "studio" | "feedback" | "collection";

export function isReportTarget(value: unknown): value is ReportTarget {
  return (
    value === "sketch" ||
    value === "studio" ||
    value === "feedback" ||
    value === "collection"
  );
}

/* eslint-disable p5stage/both-languages -- 管理画面だけに出す */
const TARGET_LABELS: Record<ReportTarget, string> = {
  sketch: "作品",
  studio: "スタジオ",
  feedback: "感想",
  collection: "コレクション",
};
/* eslint-enable p5stage/both-languages */

/** 管理画面に出す種類の表示名。 */
export function reportTargetLabel(target: ReportTarget): string {
  return TARGET_LABELS[target];
}

/** 通報の理由。利用規約の禁止事項 (第 6 条) に沿う。並びは画面に出す順。 */
export const REPORT_REASONS = [
  "phishing",
  "spam",
  "harassment",
  "rights",
  "inappropriate",
  "other",
] as const;

export type ReportReason = (typeof REPORT_REASONS)[number];

const REASON_MESSAGES = {
  phishing: "reportPhishing",
  spam: "reportSpam",
  harassment: "reportHarassment",
  rights: "reportRights",
  inappropriate: "reportInappropriate",
  other: "reportOther",
} as const satisfies Record<ReportReason, string>;

/** 添える言葉の上限 (文字)。 */
export const REPORT_NOTE_MAX_LENGTH = 500;

/**
 * 片付いていない通報の通報者がこの人数に達したら、運営が判断するまで一覧から仮に外す
 * (決定 3)。同じ人の通報は 1 件なので、1 人が何度送っても届かない。
 */
export const REPORT_HOLD_THRESHOLD = 3;

/**
 * 運営の処分 (`sketches.moderation_hold`)。
 *
 * - `pending` — 通報がたまり、運営が判断するまで仮に外している
 * - `hidden` — 運営が一覧から外すと決めた
 */
export type ModerationHold = "pending" | "hidden";

/** 運営の処分として読める値か。 */
export function isModerationHold(value: unknown): value is ModerationHold {
  return value === "pending" || value === "hidden";
}

/** 理由として読める値か。 */
export function isReportReason(value: unknown): value is ReportReason {
  return REPORT_REASONS.includes(value as ReportReason);
}

/** 理由の表示名。 */
export function reportReasonLabel(
  reason: ReportReason,
  locale: Locale
): string {
  return sketchMessages(locale)[REASON_MESSAGES[reason]];
}

/** 受け付けた通報の中身。 */
export interface ReportInput {
  readonly reason: ReportReason;
  /** 添える言葉。空・空白だけなら null。 */
  readonly note: string | null;
}

/**
 * 通報の API の本文 `{ reason, note? }` を読む。読めなければ利用者に見せる理由を返す。
 */
export function parseReportInput(
  body: unknown
): { ok: true; input: ReportInput } | { ok: false; message: string } {
  if (typeof body !== "object" || body === null) {
    return { ok: false, message: "通報の内容を読めませんでした" };
  }
  const { reason, note } = body as { reason?: unknown; note?: unknown };
  if (!isReportReason(reason)) {
    return { ok: false, message: "通報の理由を選んでください" };
  }
  if (note !== undefined && note !== null && typeof note !== "string") {
    return { ok: false, message: "添える言葉を読めませんでした" };
  }
  const trimmed = (note ?? "").trim();
  // 数えるのはコードポイント (画面の maxlength は UTF-16 の単位で、これより厳しい)。
  if ([...trimmed].length > REPORT_NOTE_MAX_LENGTH) {
    return {
      ok: false,
      message: `添える言葉は ${String(REPORT_NOTE_MAX_LENGTH)} 文字までです`,
    };
  }
  return {
    ok: true,
    input: { reason, note: trimmed === "" ? null : trimmed },
  };
}

/** 通報を受けるかの判断に要る作品の状態。tombstone (削除済み) は `null` として渡す。 */
export interface ReportSubject {
  readonly ownerId: number;
}

export type ReportPlan =
  | { readonly kind: "accept" }
  | {
      readonly kind: "reject";
      readonly status: 404 | 422;
      readonly code: string;
      readonly message: string;
    };

/**
 * 通報を受けるか。削除した作品は「無い」、自分の作品は断る。限定公開・凍結した作品も
 * URL から開けた人は通報できる (決定 1)。
 */
export function planReport(
  sketch: ReportSubject | null,
  reporterId: number
): ReportPlan {
  if (sketch === null) {
    return {
      kind: "reject",
      status: 404,
      code: "not_found",
      message: "作品が見つかりません",
    };
  }
  if (sketch.ownerId === reporterId) {
    return {
      kind: "reject",
      status: 422,
      code: "own_sketch",
      message: "自分の作品は通報できません",
    };
  }
  return { kind: "accept" };
}

/** 通報を受けるかの判断に要るスタジオの状態。削除したスタジオは `null` として渡す。 */
export interface StudioReportSubject {
  /** 通報する人がそのスタジオのページを見られるか (`canViewStudio`)。 */
  readonly viewable: boolean;
  /** 通報する人がそのスタジオの主催 (作成者・共同主催) か。 */
  readonly host: boolean;
}

/**
 * スタジオの通報を受けるか (#529)。対象はスタジオ全体 (説明文やコレクションの単位に
 * 分けない — どこが問題かは添える言葉に書く)。
 *
 * - 削除したスタジオ・ページを見られないスタジオ (`members` の非所属者) は「無い」と同じ
 *   404 にする。区別すると、members のスタジオの存在を ID から確かめられる
 * - 主催 (共同主催を含む) は自分のスタジオを通報できない (作品で作者を弾くのと同じ)
 * - 主催でない所属者と、ページを見られる人 (`unlisted`) は通報できる
 */
export function planStudioReport(
  subject: StudioReportSubject | null
): ReportPlan {
  if (subject === null || !subject.viewable) {
    return {
      kind: "reject",
      status: 404,
      code: "not_found",
      message: "スタジオが見つかりません",
    };
  }
  if (subject.host) {
    return {
      kind: "reject",
      status: 422,
      code: "own_studio",
      message: "自分が主催するスタジオは通報できません",
    };
  }
  return { kind: "accept" };
}

/** 感想を通報できるかの判断に要る状態 (#535 / ADR 0120)。無い・読めない感想は `null`。 */
export interface FeedbackReportSubject {
  /** 通報する人がその感想を書いた本人か。 */
  readonly own: boolean;
}

/**
 * 感想の通報を受けるか (ADR 0120 決定 6)。読めない感想 (非所属者・見えない行・消した・
 * 取り下げ中) は「無い」と同じ 404。書いた本人は断る。主催は通報できる (消せるが、繰り返す
 * 相手を運営に知らせる手段として残す)。
 */
export function planFeedbackReport(
  subject: FeedbackReportSubject | null
): ReportPlan {
  if (subject === null) {
    return {
      kind: "reject",
      status: 404,
      code: "not_found",
      message: "感想が見つかりません",
    };
  }
  if (subject.own) {
    return {
      kind: "reject",
      status: 422,
      code: "own_feedback",
      message: "自分の感想は通報できません",
    };
  }
  return { kind: "accept" };
}

/**
 * 個人のコレクションの通報を受けるか (#1540)。見られないコレクションは `null` で渡す。
 */
export function planCollectionReport(
  collection: ReportSubject | null,
  reporterId: number
): ReportPlan {
  if (collection === null) {
    return {
      kind: "reject",
      status: 404,
      code: "not_found",
      message: "コレクションが見つかりません",
    };
  }
  if (collection.ownerId === reporterId) {
    return {
      kind: "reject",
      status: 422,
      code: "own_collection",
      message: "自分のコレクションは通報できません",
    };
  }
  return { kind: "accept" };
}

/**
 * スタジオの所属者と主催に見せる帯 (#529)。運営が制限した (`hidden`) 間だけ出す。
 * 理由・通報の数・通報者は出さない (決定 5 と同じく通報者を守るため)。
 */
export function studioRestrictedNote(locale: Locale): string {
  return studioMessages(locale).restricted;
}

/**
 * 通報がたまって仮に外している (`pending`) 公開のスタジオの主催に見せる知らせ (ADR 0116 の
 * 決定 5)。作品の作者への知らせ (`moderationHoldNote`) と同じく、理由・数・通報者は出さない。
 */
export function studioListingHoldNote(locale: Locale): string {
  return studioMessages(locale).listingHeld;
}

/**
 * 作者に見せる知らせ (決定 5)。理由・通報の数・通報者は出さない。仮に外しているのか
 * 外すと決めたのかも分けない (分けると、通報がたまったことが作者に分かる)。
 */
export function moderationHoldNote(locale: Locale): string {
  return sketchMessages(locale).moderationHold;
}

/** 管理画面の操作。 */
export type ModerationAction = "hide" | "restore";

export function isModerationAction(value: unknown): value is ModerationAction {
  return value === "hide" || value === "restore";
}

/** 操作が書く処分の値。戻すときは NULL (外していない)。 */
export function moderationHoldFor(
  action: ModerationAction
): ModerationHold | null {
  return action === "hide" ? "hidden" : null;
}

/* eslint-disable p5stage/both-languages -- ここから下は、管理画面だけに出す */

/**
 * 管理画面に出す処分の表示名。スタジオの `hidden` は一覧から外すのに加えて説明文と
 * 参加を止めるので「制限している」と呼ぶ (#529)。
 */
export function moderationHoldLabel(
  hold: ModerationHold | null,
  target: ReportTarget = "sketch"
): string {
  if (target === "feedback") {
    if (hold === "pending") return "仮に非表示 (判断待ち)";
    return hold === "hidden" ? "非表示にしている" : "表示している";
  }
  if (hold === "pending") return "仮に外している (判断待ち)";
  if (target === "collection") {
    return hold === "hidden" ? "非表示にしている" : "表示している";
  }
  if (target === "studio") {
    return hold === "hidden" ? "制限している" : "制限していない";
  }
  if (hold === "hidden") return "一覧から外している";
  return "外していない";
}

/** 管理画面のボタンの文言。 */
export interface ModerationActionLabels {
  /** 未処理の通報に対して処分する。 */
  readonly hide: string;
  /** 未処理の通報に対して、問題なしとして片付ける。 */
  readonly dismiss: string;
  /** 処分しているものを後から戻す。 */
  readonly restore: string;
}

export function moderationActionLabels(
  target: ReportTarget
): ModerationActionLabels {
  switch (target) {
    case "studio":
      return {
        hide: "制限する",
        dismiss: "問題なしとして戻す",
        restore: "制限を解く",
      };
    case "feedback":
    case "collection":
      return {
        hide: "非表示にする",
        dismiss: "問題なしとして戻す",
        restore: "表示に戻す",
      };
    case "sketch":
      return {
        hide: "一覧から外す",
        dismiss: "問題なしとして戻す",
        restore: "一覧に戻す",
      };
  }
}
