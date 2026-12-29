import type { Environment } from "../../packages/shared/src/environment";

import { releaseContext as actual } from "../../apps/web/src/lib/release/context";
import { FAKE_VIEWER } from "../fake-github/viewer";

/**
 * 替える値を要求から読む。**ヘッダーか、同じ名前の cookie。** ブラウザの WebSocket のハンドシェイクには
 * `setExtraHTTPHeaders` のヘッダーが付かないので、ライブ (#1182) の試験は cookie で渡す。
 */
function readOverride(request: Request, name: string): string | null {
  const header = request.headers.get(name);
  if (header !== null) return header;
  for (const pair of (request.headers.get("Cookie") ?? "").split(";")) {
    const [key, value] = pair.trim().split("=", 2);
    if (key === name && value !== undefined) return value;
  }
  return null;
}

export function releaseContext(
  request: Request,
  values: Record<string, unknown>
): ReturnType<typeof actual> {
  const context = actual(request, values);
  if (context?.environment !== "local") return context;
  const name = readOverride(request, "X-Test-Environment");
  if (name !== "dev" && name !== "production" && name !== "beta")
    return {
      ...context,
      // 文言で要素を探す試験は、何も付かない URL を日本語の画面として読む。英語を既定にした環境は
      // `languages.spec.ts` が確かめる (#1315)。どの環境でも提供しない段階は型に無いので、`offered` が
      // 知らない値を渡す。
      phaseOf: (feature) =>
        feature === "englishDefault"
          ? ("closed" as Environment)
          : context.phaseOf(feature),
    };
  // 段階を替えられる機能と、その値を渡すヘッダー。
  const header = {
    stageViewing: null,
    stageEditing: "X-Test-Editing",
    studioParticipation: "X-Test-Participation",
    studioHosting: "X-Test-Hosting",
    liveViewing: "X-Test-Live-Viewing",
    liveBroadcasting: "X-Test-Live-Broadcasting",
    castPerforming: "X-Test-Cast",
    englishDefault: "X-Test-English",
    personalCollections: null,
    followNotices: null,
    editorCustomization: null,
    revisionNotes: null,
  } as const;
  return {
    environment: name,
    developerIds:
      readOverride(request, "X-Test-Removed") === null
        ? String(FAKE_VIEWER.id)
        : "",
    phaseOf(feature) {
      const key = header[feature];
      const phase = key === null ? null : readOverride(request, key);
      if (phase === "dev" || phase === "beta" || phase === "production")
        return phase;
      // 今の段階によらず、ほかの機能がすべて出ている環境として試す。
      if (
        feature !== "englishDefault" &&
        readOverride(request, "X-Test-Others") === "production"
      )
        return "production";
      // 上と同じ理由で、段階を渡さない試験には英語を出さない (環境を dev に替えただけの試験を含む)。
      if (feature === "englishDefault") return "closed" as Environment;
      return context.phaseOf(feature);
    },
  };
}
