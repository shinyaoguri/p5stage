import { releaseContext as actual } from "../../apps/web/src/lib/release/context";
import { FAKE_VIEWER } from "../fake-github/viewer";

export function releaseContext(
  request: Request,
  values: Record<string, unknown>
): ReturnType<typeof actual> {
  const context = actual(request, values);
  if (context?.environment !== "local") return context;
  const name = request.headers.get("X-Test-Environment");
  if (name !== "dev" && name !== "production" && name !== "beta")
    return context;
  const phase = request.headers.get("X-Test-Editing");
  return {
    environment: name,
    developerIds: request.headers.has("X-Test-Removed")
      ? ""
      : String(FAKE_VIEWER.id),
    phaseOf(feature) {
      if (
        feature === "stageEditing" &&
        (phase === "dev" || phase === "beta" || phase === "production")
      )
        return phase;
      return context.phaseOf(feature);
    },
  };
}
