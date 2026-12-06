/**
 * 作品のライセンスを変える (#289 / ADR 0044 の決定 2〜5)。
 *
 * - `PUT` `{ "license": "<SPDX の識別子>" }` — D1 の値を変え、Gist の `LICENSE` を書き直す
 *
 * メタデータの PATCH (`../[id].ts`) に混ぜないのは、こちらは **Gist にも書く** うえに
 * **派生の縛り** (決定 4) を確かめる要があるから。タイトルや公開範囲の変更と同じ口に
 * 置くと、どの項目を送ったかで GitHub へ行くかどうかが変わる口になる。
 *
 * 書けるのは作者本人だけ。他人の作品・無い作品・削除した作品は同じ 404 (存在を漏らさない)。
 * Gist が消えて凍結した作品 (ADR 0026) は 409 — もう Gist に書けない。
 *
 * **配信の版は進めない** (`publishRevision` を呼ばない)。`LICENSE` は配信の写しに
 * 載らない (`parseGistContent` が外す) ので、写しを作り直す意味が無い。Gist の先頭が
 * D1 の `current_revision` より進むのは作者が GitHub で直接編集したときと同じ状態で、
 * 配信の再検証 (ADR 0011) が次に拾う。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { GistError } from "../../../../lib/github/gist";
import { fromGistError } from "../../../../lib/github/gist-http";
import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
  requireTermsAccepted,
} from "../../../../lib/http/api";
import { githubOrigins } from "../../../../lib/session/context";
import { isSketchId } from "../../../../lib/sketches/id";
import {
  isLicense,
  licenseFileContent,
  licenseOptions,
} from "../../../../lib/sketches/license";
import {
  licenseFileParent,
  sketchUrl,
  writeGistLicense,
} from "../../../../lib/sketches/license-sync";
import {
  getLicenseParent,
  getSketch,
  setSketchLicense,
} from "../../../../lib/sketches/store";

export const prerender = false;

/** 見つからない。**他人のものだった場合もこれを返す** (存在を漏らさない)。 */
function notFound(): Response {
  return jsonError(404, "not_found", "作品が見つかりません");
}

export const PUT: APIRoute = async ({ request, url, params }) => {
  // 状態を変える口なので、書き込み口と同じ守りを通す (ADR 0008)。
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  // 外へ出ていく Gist に書く口なので、保存と同じく今の版の規約への同意を求める (ADR 0045)。
  const terms = await requireTermsAccepted(auth.session);
  if ("response" in terms) return terms.response;

  const id = params.id ?? "";
  if (!isSketchId(id)) return notFound();

  const parsed = await readJsonBody(request);
  if ("response" in parsed) return parsed.response;

  const sketch = await getSketch(env.DB, id);
  if (sketch === null || sketch.ownerId !== auth.session.user.id) {
    return notFound();
  }
  if (sketch.gistDeletedAt !== null) {
    return jsonError(
      409,
      "gist_deleted",
      "GitHub 上で Gist が削除されたため、この作品のライセンスはもう変えられません"
    );
  }

  // 未指定 (null) へは戻させない。作者が一度選んだ外向きの許しを取り消すことになり、
  // 新しく選ぶ作品に未指定を選ばせない決まり (決定 5) とも食い違う。
  const license = (parsed.body as { license?: unknown } | null)?.license;
  if (!isLicense(license)) {
    return jsonError(400, "invalid_input", "ライセンスの指定が不正です");
  }

  // 派生なら親を引く (削除した親も引く — 元の作者のクレジットと縛りは消えない)。
  const parent =
    sketch.forkedFromSketchId === null
      ? null
      : await getLicenseParent(env.DB, sketch.forkedFromSketchId);
  const choice = licenseOptions({
    // 親の行そのものが無い (系譜だけが残った) なら、他人の作品からの派生として
    // 派生した時点の値で縛る (縛りを外す根拠が無い)。
    own: parent !== null && parent.ownerId === sketch.ownerId,
    isFork: sketch.forkedFromSketchId !== null,
    forkedFromLicense: sketch.forkedFromLicense,
    parentLicenseNow: parent?.license ?? null,
  });
  if (!choice.options.includes(license)) {
    return jsonError(
      409,
      "license_locked",
      choice.options.length === 0
        ? "派生元の作品のライセンスが未指定のため、この作品のライセンスは元の作者が選ぶまで変えられません"
        : "派生元の作品のライセンスにより、この作品はそのライセンスに変えられません"
    );
  }

  // 先に Gist へ書く。Gist に書けなかったのに D1 だけ変わると、画面は新しいライセンスを
  // 言うのに外へ出ている写しは古いまま残る。逆 (Gist だけ進んだ) は、次の保存か
  // ここをもう一度呼べば揃う。
  if (sketch.gistId !== null) {
    const content = licenseFileContent(
      {
        license,
        authorLogin: auth.session.user.login,
        url: sketchUrl(url.origin, sketch.id),
      },
      parent === null
        ? null
        : licenseFileParent(url.origin, parent, choice.forkedFromLicense)
    );
    try {
      await writeGistLicense({
        apiOrigin: githubOrigins().api,
        token: auth.session.token,
        gistId: sketch.gistId,
        content,
        title: sketch.title,
      });
    } catch (error) {
      // 404 でも凍結はしない (確かめ直して凍らせるのは保存の口の役目 — ADR 0026)。
      // ここは「今は Gist に書けない」として返し、D1 は変えない。
      if (error instanceof GistError) return fromGistError(error);
      throw error;
    }
  }

  const written = await setSketchLicense(
    env.DB,
    sketch.id,
    auth.session.user.id,
    license,
    choice.forkedFromLicense
  );
  // Gist に書いている間に削除・凍結された。
  if (!written) return notFound();

  return Response.json(
    { license, options: choice.options },
    { headers: { "Cache-Control": "no-store" } }
  );
};
