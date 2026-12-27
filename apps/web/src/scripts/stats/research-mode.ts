/**
 * このページの研究用の記録の送り方を、本体に 1 度だけ尋ねる (#1342 / ADR 0815 決定 1)。
 *
 * 未ログインの件数 (`counts`) と、ログイン中の操作の記録 (`log`) の両方が同じ答えを使うので、
 * 片方だけが送られる。引けなければ `off`。停止の印・GPC / DNT・保存できない環境では、呼ぶ側が
 * 先に見て、尋ねもしない。
 */

import type { ResearchMode } from "../../lib/stats/research-access";

let asked: Promise<ResearchMode> | null = null;

async function ask(): Promise<ResearchMode> {
  try {
    const response = await fetch("/api/research/mode");
    if (!response.ok) return "off";
    const { mode } = (await response.json()) as { mode?: unknown };
    return mode === "counts" || mode === "log" ? mode : "off";
  } catch {
    return "off";
  }
}

export function researchMode(): Promise<ResearchMode> {
  return (asked ??= ask());
}
