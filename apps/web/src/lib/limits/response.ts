/** 量の上限 (`creation.ts`・`daily-usage.ts` — ADR 1283) に達したときの応答。 */

import { jsonError } from "../http/api";

import { CreationLimitError } from "./creation";
import { DAY_MS, spendDaily, type DailyUsageKind } from "./daily-usage";

const MESSAGES: Readonly<Record<DailyUsageKind, string>> = {
  create:
    "1 日に作れる数の上限に達しました。日本時間の朝 9 時を過ぎてからお試しください",
  upload:
    "1 日にアップロードできる量の上限に達しました。日本時間の朝 9 時を過ぎてからお試しください",
};

/** `amount` を今日の分に足し、上限を超えるなら 429 の応答を返す。通すなら null。 */
export async function checkDailyLimit(
  db: D1Database,
  userId: number,
  kind: DailyUsageKind,
  amount: number,
  now: number
): Promise<Response | null> {
  if (await spendDaily(db, userId, kind, amount, now)) return null;
  const response = jsonError(429, `daily_${kind}_limit`, MESSAGES[kind]);
  response.headers.set(
    "Retry-After",
    String(Math.ceil((DAY_MS - (now % DAY_MS)) / 1000))
  );
  return response;
}

/** 数の上限で作れなかったときの応答。違うエラーはそのまま投げる。 */
export function creationLimitResponse(error: unknown): Response {
  if (error instanceof CreationLimitError) {
    return jsonError(409, "creation_limit", error.message);
  }
  throw error;
}
