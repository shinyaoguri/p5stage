/**
 * 研究用の記録を、この要求の人から集めてよいか (#1341 / ADR 0815 決定 1・3)。
 *
 * 画面に答える API と、記録を受ける API が同じ判定を通す (画面の判定だけに頼らない)。
 * 本人が止める・取り出す・消すは、送り始めていなくても、どの国からでも使える。
 */

import { env } from "cloudflare:workers";
import {
  isResearchRegion,
  type RegionSignals,
  type ResearchLogService,
} from "@p5stage/shared";

import { jsonError, requireSession } from "../http/api";
import { readPrivacyVersion } from "../legal/config";

import { researchStatsOrigin, researchStatsStarted } from "./research";

/** 作品ページが記録をどう送るか。理由は返さない。 */
export type ResearchMode = "off" | "counts" | "log";

/** 研究用の Worker への service binding。Beta・Dev には無い。 */
function researchLog(): ResearchLogService | null {
  return (
    (env as unknown as { RESEARCH_LOG?: ResearchLogService }).RESEARCH_LOG ??
    null
  );
}

/** 送り始めていて、集めてよい接続元か。 */
export function researchCollects(request: Request, url: URL): boolean {
  const started = researchStatsStarted({
    privacyVersion: readPrivacyVersion(),
    statsOrigin: researchStatsOrigin(env.PUBLIC_STATS_ORIGIN, url.origin),
  });
  return started && isResearchRegion((request as { cf?: RegionSignals }).cf);
}

/** ログインしている本人と、その人の記録の service binding。`userId` は必ずセッションから取る。 */
export async function requireResearchLog(
  request: Request
): Promise<
  | { readonly userId: number; readonly log: ResearchLogService }
  | { readonly response: Response }
> {
  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth;
  const log = researchLog();
  if (log === null) {
    return {
      response: jsonError(
        503,
        "research_unavailable",
        "この環境では利用状況の記録を扱っていません"
      ),
    };
  }
  return { userId: auth.session.user.id, log };
}

/** この人の送り方。`userId` はログインしていなければ `null`。確かめられなければ `off`。 */
export async function researchMode(
  collects: boolean,
  userId: () => Promise<number | null>
): Promise<ResearchMode> {
  if (!collects) return "off";
  try {
    const id = await userId();
    if (id === null) return "counts";
    return (await researchLog()?.isRecording(id)) === true ? "log" : "off";
  } catch {
    return "off";
  }
}
