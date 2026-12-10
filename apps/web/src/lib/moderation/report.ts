/**
 * 作品の通報と運営の処分 (#451 / ADR 0085) の純ロジック。
 *
 * D1 に触らない (`store.ts` が書く)。作品ページのダイアログ・通報の API・管理画面が
 * 同じ理由の並びと検証を使う。
 */

/** 通報の理由。利用規約の禁止事項 (第 6 条) に沿う。並びは画面に出す順。 */
export const REPORT_REASONS = [
  { value: "phishing", label: "フィッシング・詐欺" },
  { value: "spam", label: "スパム・宣伝" },
  { value: "harassment", label: "嫌がらせ・差別" },
  { value: "rights", label: "権利の侵害" },
  { value: "inappropriate", label: "不適切な内容" },
  { value: "other", label: "その他" },
] as const;

export type ReportReason = (typeof REPORT_REASONS)[number]["value"];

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
  return REPORT_REASONS.some((reason) => reason.value === value);
}

/** 理由の表示名。 */
export function reportReasonLabel(reason: ReportReason): string {
  return (
    REPORT_REASONS.find((entry) => entry.value === reason)?.label ?? reason
  );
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

/**
 * 作者に見せる知らせ (決定 5)。理由・通報の数・通報者は出さない。仮に外しているのか
 * 外すと決めたのかも分けない (分けると、通報がたまったことが作者に分かる)。
 */
export function moderationHoldNote(): string {
  return "運営の確認のため、一覧から外しています。心当たりが無いときは、利用規約の窓口からお知らせください";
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

/** 管理画面に出す処分の表示名。 */
export function moderationHoldLabel(hold: ModerationHold | null): string {
  if (hold === "pending") return "仮に外している (判断待ち)";
  if (hold === "hidden") return "一覧から外している";
  return "外していない";
}
