/**
 * 今の要求が管理者のものか (ADR 0025)。
 *
 * ログインの仕組みは本体のものをそのまま使い (`currentSession`)、その人の
 * GitHub 数値 ID が `ADMIN_GITHUB_IDS` に載っているかだけを見る。
 */

import { env } from "cloudflare:workers";

import { currentSession } from "../session/context";

import { parseAdminIds } from "./admin-ids";

/** 管理者ならその人の ID と login、そうでなければ null。 */
export async function currentAdmin(
  request: Request,
  now: number
): Promise<{ readonly id: number; readonly login: string } | null> {
  // 許可リストが空なら、セッションを引く (D1 と鍵の導出) 前に断る。
  const admins = parseAdminIds(env.ADMIN_GITHUB_IDS);
  if (admins.size === 0) return null;

  const session = await currentSession(request, now);
  if (session === null || !admins.has(session.user.id)) return null;
  return { id: session.user.id, login: session.user.login };
}
