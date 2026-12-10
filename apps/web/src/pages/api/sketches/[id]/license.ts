/**
 * 作品のライセンスを変える (#289 / ADR 0044 の決定 2〜5)。
 *
 * - `GET` — 今の値と、後から変えられる範囲 (`{ license, options }`)。持ち主だけ
 * - `PUT` `{ "license": "<SPDX の識別子>" }` — D1 の値を変え、Gist の `LICENSE` を書き直す。
 *   応答は `{ license, options, revision }` (`revision` は書いた後の Gist の版。Gist が
 *   まだ無ければ null)
 *
 * メタデータの PATCH (`../[id].ts`) に混ぜないのは、こちらは **Gist にも書く** うえに
 * **派生の縛り** (決定 4) を確かめる要があるから。タイトルや公開範囲の変更と同じ
 * エンドポイントに置くと、どの項目を送ったかで GitHub へ行くかどうかが変わる
 * エンドポイントになる。
 *
 * 書けるのは作者本人だけ。他人の作品・無い作品・削除した作品は同じ 404 (存在を漏らさない)。
 * Gist が消えて凍結した作品 (ADR 0026) は 409 — もう Gist に書けない。
 *
 * **このエンドポイントは配信の版を進めない** (`publishRevision` を呼ばない)。`LICENSE` は
 * 配信用のコピーに載らない (`parseGistContent` が外す) ので、ここでコピーを作り直す
 * 意味が無い。ただし Gist の先頭は進むので、作者が GitHub で直接編集したときと
 * 同じく、配信の再検証 (ADR 0011) が**中身の同じ版を 1 つ載せる**。ライブで見ている
 * 閲覧者には、そのとき再読み込みが 1 回届く。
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
  licenseAssetNames,
  licenseOptions,
} from "../../../../lib/sketches/license";
import {
  composeLicenseText,
  writeGistLicense,
} from "../../../../lib/sketches/license-sync";
import { getRevision } from "../../../../lib/sketches/revision-store";
import {
  getLicenseBoundary,
  getSketch,
  setSketchLicense,
} from "../../../../lib/sketches/store";

export const prerender = false;

/** 見つからない。**他人のものだった場合もこれを返す** (存在を漏らさない)。 */
function notFound(): Response {
  return jsonError(404, "not_found", "作品が見つかりません");
}

/**
 * 今のライセンスと、後から変えられる範囲 (`{ license, options }` — PUT の応答と同じ形)。
 *
 * 作品ページの派生のダイアログが、**自分の作品から派生させるとき**の選択肢に使う。
 * 範囲は系譜をさかのぼって決まり (`getLicenseBoundary`)、作品ページの HTML には
 * 焼けない (共有キャッシュに載るので、人ごとの値を入れない)。他人の作品からの派生の
 * 選択肢は親のライセンスだけで決まる (`allowedChildLicenses`) ので、ここは要らない。
 *
 * 読むだけなので規約への同意は求めない。持ち主でなければ 404 (存在を漏らさない)。
 * D1 だけを読み、GitHub へは行かない。
 */
export const GET: APIRoute = async ({ request, params }) => {
  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const id = params.id ?? "";
  if (!isSketchId(id)) return notFound();

  const sketch = await getSketch(env.DB, id);
  if (sketch === null || sketch.ownerId !== auth.session.user.id) {
    return notFound();
  }

  // 凍結した作品はもう Gist に書けず、変えられる先は無い (派生の元にもならない)。
  const options =
    sketch.gistDeletedAt !== null
      ? []
      : licenseOptions(await getLicenseBoundary(env.DB, sketch.id)).options;
  return Response.json(
    { license: sketch.license, options },
    { headers: { "Cache-Control": "private, no-store" } }
  );
};

export const PUT: APIRoute = async ({ request, url, params }) => {
  // 状態を変えるので、書き込み系のエンドポイントと同じ守りを通す (ADR 0008)。
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  // 外へ出ていく Gist に書くので、保存と同じく今の版の規約への同意を求める (ADR 0045)。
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

  // 縛りは系譜をさかのぼって決める。自分の作品からの派生でも、その先に他人の作品からの
  // 派生があれば縛りを引き継ぐ (`LicenseBoundary`)。tombstone になった親も辿る。
  const boundary = await getLicenseBoundary(env.DB, sketch.id);
  const choice = licenseOptions(boundary);
  if (!choice.options.includes(license)) {
    return jsonError(
      409,
      "license_locked",
      choice.options.length === 0
        ? "派生元の作品のライセンスが未指定のため、この作品のライセンスは元の作者が選ぶまで変えられません"
        : "派生元の作品のライセンスにより、この作品はそのライセンスに変えられません"
    );
  }

  // 縛りの根拠を書き換えるのは、この作品自身が境界のときだけ (未指定の親の作者が後から
  // 選んだ — `licenseOptions` の「解除」)。境界がもっと上の作品なら、その作品の値には
  // 触らない — 判定のたびに境界の親の今の値を見るので、書き換えなくても同じ答えになる。
  const forkedFromLicense =
    boundary !== null && boundary.sketchId === sketch.id
      ? choice.basis
      : sketch.forkedFromLicense;
  const next = { ...sketch, license, forkedFromLicense };

  // 先に Gist へ書く。Gist に書けなかったのに D1 だけ変わると、画面は新しいライセンスを
  // 示すのに外へ出ているコピーは古いまま残る。逆 (Gist だけ進んだ) は、次の保存か
  // ここをもう一度呼べば揃う。
  // Gist の新しい先頭の版。エディタは下書きの「どの版の上に書いたか」をこれへ進める
  // (#168) — 進めないと、次に開いたとき下書きが古い版の上にあると読まれ、作者の
  // コードは何も変わっていないのに「古い版から書いた下書き」の帯が出る。
  let revision: string | null = null;
  if (sketch.gistId !== null) {
    // 派生なら直接の親を引いて元の作者・元作品・元のライセンスを書く (削除した親も引く)。
    // アセットの名前は配信用のコピー (R2) の今の版から読む (#395)。Gist は読みに行かない
    // — ここは `LICENSE` だけを書き換えるエンドポイントで、作者のコードを読む要が無い。
    // コピーが無い (まだ配信していない・失われた) ときは並べずに書き、次の保存で揃う。
    const files =
      sketch.currentRevision === null
        ? null
        : await getRevision(env.CONTENT, sketch.gistId, sketch.currentRevision);
    const content = await composeLicenseText(
      env.DB,
      url.origin,
      next,
      auth.session.user.login,
      files === null ? [] : licenseAssetNames(files)
    );
    try {
      const written = await writeGistLicense({
        apiOrigin: githubOrigins().api,
        token: auth.session.token,
        gistId: sketch.gistId,
        content,
        title: sketch.title,
      });
      revision = written.revision;
    } catch (error) {
      // 404 でも凍結はしない (確かめ直して凍らせるのは保存のエンドポイントの役目 — ADR 0026)。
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
    forkedFromLicense
  );
  // Gist に書いている間に削除・凍結された。
  if (!written) return notFound();

  return Response.json(
    { license, options: choice.options, revision },
    { headers: { "Cache-Control": "no-store" } }
  );
};
