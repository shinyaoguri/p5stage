import { webEnvironment } from "../http/environment";
import { phaseOf } from "./stages";

/** 本体の要求先を照合してから、その Worker に配った段階と開発者指定を読む。 */
export function releaseContext(
  request: Request,
  values: Record<string, unknown>
) {
  const environment = webEnvironment(values);
  if (!environment || new URL(request.url).origin !== values.PUBLIC_WEB_ORIGIN)
    return null;
  return { environment, developerIds: values.DEVELOPER_GITHUB_IDS, phaseOf };
}
