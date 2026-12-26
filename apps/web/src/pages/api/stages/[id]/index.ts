import type { APIRoute } from "astro";
import { jsonError } from "../../../../lib/http/api";
import { json, save } from "../../../../lib/stages/api";
import { readableStage } from "../../../../lib/stages/access";
import { refuseUnsupported } from "../../../../lib/release/required-feature";
export const prerender = false;
export const GET: APIRoute = async ({ params, request, url }) => {
  const download = url.searchParams.has("download");
  const access = await readableStage(request, params.id ?? "", download);
  if (!access) return jsonError(404, "not_found");
  // 本人の退避 (download) は、保存済みの設定をそのまま渡す。
  const unsupported =
    !download && refuseUnsupported(access.stage.requiredFeature, "stage");
  if (unsupported) return unsupported;
  const response = json(access.stage);
  if (download)
    response.headers.set(
      "Content-Disposition",
      'attachment; filename="stage.json"'
    );
  return response;
};
export const PUT: APIRoute = ({ request, url, params }) =>
  save(request, url, params.id ?? "");
