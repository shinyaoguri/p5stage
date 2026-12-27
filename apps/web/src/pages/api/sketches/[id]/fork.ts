/**
 * 作品をフォークする (Phase 4-3 / #44 / ADR 0018)。
 *
 * 作品から作品を作る経路。D1 には**系譜を刻んだ新しい作品**ができ、GitHub 側では
 * 相手を問わず**新しい Gist を作る** (#445)。系譜の正本はこちら側 (ADR 0018)。
 * fork API は使わない — 派生させた人の Gist に GitHub が元の Gist へのリンク
 * (`Forked from`) を付け、閲覧者に他人の Gist の場所が渡るため。
 *
 * **GitHub に何かを作る前に、親の Gist を 1 回読む。** 検証もクォータの判定も
 * 手前で済ませ、断るときに利用者のアカウントへフォーク済みの Gist を残さない。
 * 読んだ版の SHA がそのまま `forked_from_revision` になる (D1 の
 * `current_revision` で代用すると、作者が GitHub 側で直接編集していたときに
 * 実際に複製した版とは違う SHA を刻む)。
 *
 * **派生も CC BY 4.0** (ADR 0098)。親も同じ CC BY なので、選ばせることも縛ることもない。
 * できた Gist には `LICENSE` を書き、元の作者・元作品を残す
 * (CC BY のクレジット)。
 */

import { refuseUnsupported } from "../../../../lib/release/required-feature";
import { requireGist } from "../../../../lib/sketches/gist-binding";
import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { fetchGist, GistError } from "../../../../lib/github/gist";
import { fromGistError } from "../../../../lib/github/gist-http";
import { showsLiveMark } from "../../../../lib/live/presence";
import { liveSeenBy } from "../../../../lib/live/release";
import {
  jsonError,
  rejectForeignOrigin,
  requireSession,
  requireTermsAccepted,
} from "../../../../lib/http/api";
import { readBodyLimited } from "../../../../lib/http/body";
import { createDerivedSketch } from "../../../../lib/sketches/derive";
import { githubOrigins } from "../../../../lib/session/context";
import {
  parseForkInput,
  planSketchFork,
  type ForkInput,
  type ForkSource,
  type ForkRejectionReason,
} from "../../../../lib/sketches/fork";
import { isSketchId } from "../../../../lib/sketches/id";
import { syncingKeptNames } from "../../../../lib/sketches/push-save-flow";
import { getRevision } from "../../../../lib/sketches/revision-store";
import { SketchInputError } from "../../../../lib/sketches/sketch";
import { getSketchWithOwner } from "../../../../lib/sketches/store";

export const prerender = false;

/** 無い作品も、中身を出せない作品も同じ 404 (存在を漏らさない)。 */
function notFound(): Response {
  return jsonError(404, "not_found", "作品が見つかりません");
}

/** 受け入れられなかった理由を HTTP に移す。 */
function fromRejection(reason: ForkRejectionReason, message: string): Response {
  // どれも「要求の形は正しいが、その作品は複製できない」。本文の不備 (400) とは違う。
  return jsonError(422, reason, message);
}

function noStore(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

/** 派生の元にする親の中身。どの版を写したかも残す (`forked_from_revision`)。 */
type ParentContent = ForkSource & { readonly revision: string };

/**
 * 親の今の中身を読む。
 *
 * ふつうは閲覧者のトークンで親の Gist を読む。公開 Gist も secret gist も、ID を知っていれば
 * 読める (作品ページを開ける条件と同じ強度 — ADR 0018)。
 *
 * **親の Gist へ後から送っている (#1014) なら、Gist ではなく R2 の今の版のコピーを読む。**
 * Gist は今の版より遅れうるので、読むと最新でない版を写し、下の「作者以外には顔を写す」
 * 判定 (`currentRevision` と比べる) も空振りして、伏せている途中の版を写しうる。
 */
async function readParent(
  ownerId: number,
  gistId: string,
  currentRevision: string | null,
  token: string
): Promise<ParentContent> {
  const kept = currentRevision === null ? null : await syncingKeptNames(gistId);
  if (currentRevision !== null && kept !== null) {
    const files = await getRevision(
      { db: env.DB, bucket: env.CONTENT },
      gistId,
      currentRevision
    );
    if (files === null) {
      throw new GistError("api", "元の作品の中身を読めませんでした");
    }
    // コピーに載らない大きなファイルは、REST から読んだときと同じく名前で返し、派生を断る
    // (黙って落とした派生を作らない — #1020)。
    // 一覧に載りきらない Gist は同期を始めない (`startPushSync` — #1192)。
    return {
      revision: currentRevision,
      files,
      truncated: kept,
      fileListIncomplete: false,
    };
  }
  return fetchGist(githubOrigins().api, token, gistId, ownerId);
}

export const POST: APIRoute = async ({ params, request, url }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const terms = await requireTermsAccepted(auth.session);
  if ("response" in terms) return terms.response;

  const id = params.id ?? "";
  if (!isSketchId(id)) return notFound();

  // 作者込みで引く。子の `LICENSE` に元の作者を書く。
  const parent = await getSketchWithOwner(env.DB, id);
  if (parent === null) return notFound();
  const unsupported = refuseUnsupported(parent.requiredFeature, "sketch");
  if (unsupported !== null) return unsupported;

  // まだ中身が書き出されていない作品には、複製する先がない。
  if (parent.gistId === null) {
    return jsonError(
      409,
      "not_saved",
      "この作品はまだ保存されていないので、派生させられません"
    );
  }

  // Gist が消えて凍結した作品 (ADR 0026)。続きは作れない決まりで、複製の元も
  // GitHub にもう無い。GitHub へ聞きに行く前に断る。
  if (parent.gistDeletedAt !== null) {
    return jsonError(
      409,
      "gist_deleted",
      "この作品の Gist は削除されたため、派生させられません"
    );
  }

  // 従来の本文なしの POST は空のストリームで届くこともある。
  const bytes = await readBodyLimited(request, 4096);
  if (bytes === null) return jsonError(413, "too_large", "本文が大きすぎます");
  let input: ForkInput;
  try {
    const body: unknown =
      bytes.length === 0 ? {} : JSON.parse(new TextDecoder().decode(bytes));
    input = parseForkInput(body, parent);
  } catch (error) {
    if (error instanceof SyntaxError) {
      return jsonError(400, "invalid_body", "本文を解釈できませんでした");
    }
    if (error instanceof SketchInputError) {
      return jsonError(400, "invalid_input", error.message);
    }
    throw error;
  }
  const { title, visibility, sourceVisibility } = input;
  // 共有キャッシュや開いたままの画面で「公開」が初期選択されていても、
  // 今は限定公開なら注意を見て選び直すまで公開しない (#975)。
  if (
    visibility === "public" &&
    sourceVisibility === "public" &&
    parent.visibility === "unlisted"
  ) {
    return jsonError(
      409,
      "source_unlisted",
      "元の作品が限定公開に変わりました。公開範囲を選び直してください"
    );
  }

  let source: ParentContent;
  try {
    await requireGist(env.DB, parent);
    source = await readParent(
      parent.ownerId,
      parent.gistId,
      parent.currentRevision,
      auth.session.token
    );
  } catch (error) {
    if (error instanceof GistError) {
      // 既定の 404 は「Gist を外して保存し直せます」と案内するが、**他人の作品を
      // フォークしようとした人にその権限は無い**。専用の文言に差し替える。
      return fromGistError(
        error,
        jsonError(
          404,
          "gist_not_found",
          "元になった Gist が見つかりません。作者が削除したか、非公開にした可能性があります"
        )
      );
    }
    throw error;
  }

  // 作者以外が編集の回の途中の作品を派生させるなら、複製するのは作品の顔 (#679 /
  // ADR 0108)。Gist の今は作者の最新 (まだ伏せている版) なので、R2 の顔の版に差し替える。
  // ライブ中なら最新のまま (作業中を見せている)。ライブを提供していない相手には顔を渡す (#1182)。
  if (
    parent.ownerId !== auth.session.user.id &&
    source.revision === parent.currentRevision &&
    parent.publishedRevision !== parent.currentRevision &&
    !showsLiveMark(await liveSeenBy(request, parent))
  ) {
    const face =
      parent.publishedRevision === null
        ? null
        : await getRevision(
            { db: env.DB, bucket: env.CONTENT },
            parent.gistId,
            parent.publishedRevision
          );
    if (parent.publishedRevision === null || face === null) {
      return jsonError(
        409,
        "not_saved",
        "この作品はまだ公開された版が無いので、派生させられません"
      );
    }
    source = {
      revision: parent.publishedRevision,
      files: face,
      // 顔のコピーに欠けの印は無い。今の Gist が欠けていれば、顔も欠けているとみなす
      // (#1192・#1199)。顔の後に足されただけのファイルでも断ることになる。
      truncated: source.truncated,
      fileListIncomplete: source.fileListIncomplete,
    };
  }

  const decision = planSketchFork(source);
  if (decision.kind === "reject") {
    return fromRejection(decision.reason, decision.message);
  }

  const made = await createDerivedSketch({
    author: auth.session.user,
    token: auth.session.token,
    origin: url.origin,
    parent,
    revision: source.revision,
    files: source.files,
    digests: decision.digests,
    title,
    visibility,
  });
  if (made.kind === "refused") return made.response;
  // `once` を渡していないので、既にある作品は返らない。
  if (made.kind === "exists") throw new Error("派生の結果が不正です");
  const { sketch, content, published } = made;
  return noStore(
    {
      sketch,
      gist: { id: content.id, url: content.url, revision: content.revision },
      files: content.files,
      published,
    },
    201
  );
};
