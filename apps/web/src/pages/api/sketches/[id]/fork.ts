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
import {
  gistScope,
  discardNewGist,
  requireGist,
} from "../../../../lib/sketches/gist-binding";
import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { quotaError } from "../../../../lib/assets/asset";
import {
  assetUsage,
  blobSizes,
  claimBlobs,
  unclaimedDigests,
} from "../../../../lib/assets/store";
import {
  createGist,
  fetchGist,
  GistError,
  type GistContent,
} from "../../../../lib/github/gist";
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
import { assertCreatable } from "../../../../lib/limits/creation";
import {
  checkDailyLimit,
  creationLimitResponse,
} from "../../../../lib/limits/response";
import { contentFingerprint } from "../../../../lib/sketches/fingerprint";
import { generateSketchId } from "../../../../lib/sketches/id";
import { githubOrigins } from "../../../../lib/session/context";
import {
  parseForkInput,
  planSketchFork,
  type ForkInput,
  type ForkSource,
  type ForkRejectionReason,
} from "../../../../lib/sketches/fork";
import {
  buildGistFiles,
  gistDescription,
  titleFileName,
} from "../../../../lib/sketches/gist-payload";
import { isSketchId } from "../../../../lib/sketches/id";
import { licenseTextFor } from "../../../../lib/sketches/license-sync";
import { publishRevision } from "../../../../lib/sketches/publish";
import { syncingKeptNames } from "../../../../lib/sketches/push-save-flow";
import { getRevision } from "../../../../lib/sketches/revision-store";
import { SketchInputError, type Sketch } from "../../../../lib/sketches/sketch";
import {
  copyTags,
  createSketchFromGist,
  getSketchWithOwner,
} from "../../../../lib/sketches/store";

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

  /*
   * アセットを引き受けられるかを、GitHub に何かを作る前に決める。
   *
   * フォークは**他人の blob を自分に計上する**唯一の経路 (ADR 0003 の補足が
   * Phase 4 に預けたもの)。台帳に実体が無いものは計上しようがないので断り、
   * 既に自分が持っている分は二重に数えない。
   */
  const sizes = await blobSizes(env.DB, decision.digests);
  const missing = decision.digests.filter((digest) => !sizes.has(digest));
  if (missing.length > 0) {
    return fromRejection(
      "unknown_asset",
      `元の作品が参照しているアセット ${missing.length} 件が見つからないため、派生させられません`
    );
  }

  const newDigests = await unclaimedDigests(
    env.DB,
    auth.session.user.id,
    decision.digests
  );
  const addedBytes = newDigests.reduce(
    (total, digest) => total + (sizes.get(digest) ?? 0),
    0
  );
  if (addedBytes > 0) {
    const over = quotaError(
      addedBytes,
      await assetUsage(env.DB, auth.session.user.id)
    );
    if (over !== null) return jsonError(409, "quota_exceeded", over);
  }

  // Gist を作ってからでは戻せないので、上限 (ADR 1283) は先に確かめる。
  const limited = await checkDailyLimit(
    env.DB,
    auth.session.user.id,
    "create",
    1,
    Date.now()
  );
  if (limited !== null) return limited;
  try {
    await assertCreatable(env.DB, "sketch", auth.session.user.id);
  } catch (error) {
    return creationLimitResponse(error);
  }

  // 作品の ID を先に決める。`LICENSE` に作品の URL (`/s/<id>`) を書くので、Gist に
  // 書く時点で要る。
  const sketchId = generateSketchId();
  // 選んだ公開範囲を最初の版から使う。限定公開なら自身の URL を書かない。中身とアセットは
  // 親のファイルをそのまま写す (#395)。派生の派生なら、親より上流の作者も書く (#709)。
  const licenseText = await licenseTextFor(
    env.DB,
    url.origin,
    { id: sketchId, visibility },
    auth.session.user.login,
    source.files,
    { newForkOf: parent.id }
  );

  // 作品の公開範囲によらず、作る Gist は常に secret (#165)。
  const isPublic = false;

  let content: GistContent;
  try {
    /*
     * 相手を問わず新しい Gist を作る (#445)。fork API を使うと、派生させた人の Gist に
     * GitHub が元の Gist へのリンク (`Forked from`) を付け、他人の Gist の場所が渡る。
     * 自分の Gist は自分で fork できない (#44) ので、自分の作品からの派生は以前から
     * この形だった。
     *
     * 中身は**今読んだ親のもの**をそのまま送る。作成の応答は書き込みの形
     * (`history` を持つ) なので、読み直す必要はない。
     *
     * `source.files` に親の `LICENSE` とタイトルファイルは入っていない
     * (`parseGistContent` が外す)。子の分はここで足す。
     */
    const created = await createGist({
      ownerId: auth.session.user.id,
      apiOrigin: githubOrigins().api,
      token: auth.session.token,
      files: buildGistFiles(source.files, {
        title,
        license: licenseText,
      }),
      description: gistDescription(title),
      isPublic,
    });
    content = {
      ...created,
      files: source.files,
      truncated: [],
      truncatedBlobs: {},
      fileListIncomplete: false,
      description: gistDescription(title),
      ownerId: auth.session.user.id,
      isPublic,
      license: licenseText,
      titleFiles: [titleFileName(title)],
    };
  } catch (error) {
    if (error instanceof GistError) return fromGistError(error);
    throw error;
  }

  // 作品より先に計上する。途中で落ちたときに残るのが「余計な計上」(手放せる) か
  // 「保存できない作品」(直せない) かの違い。
  await claimBlobs(env.DB, auth.session.user.id, newDigests, Date.now());

  const lineage = {
    sketchId: parent.id,
    revision: source.revision,
    // 子の最初の版の指紋。版がこれから動かない間は一覧に載せない (#450 / ADR 0084)。
    // 比べる相手は親の今の版ではなく、配信する子の版そのもの (`respond` が同じ
    // `content.files` を `publishRevision` へ渡す)。
    digest: await contentFingerprint(content.files),
    requiredFeature: parent.requiredFeature,
  };
  let sketch: Sketch;
  try {
    sketch = await createSketchFromGist(
      env.DB,
      auth.session.user.id,
      {
        title,
        description: parent.description,
        visibility,
      },
      content.id,
      content.isPublic,
      Date.now(),
      lineage,
      sketchId,
      gistScope()
    );
  } catch (error) {
    // 誰からも辿れない Gist を利用者のアカウントに残さない (`createAndAttach` と
    // 同じ後始末)。片付けに失敗しても、伝えるべきは元の失敗の方。
    await discardNewGist(
      env.DB,
      githubOrigins().api,
      auth.session.token,
      content.id
    );
    return creationLimitResponse(error);
  }

  // 主題は派生にも引き継ぐ (Phase 5)。要らなければ作者が外せる。失敗しても
  // フォーク自体は成立しているので、ここで作品を巻き戻さない。
  await copyTags(env.DB, parent.id, sketch.id);

  return await respond(sketch, content, 201);
};

/** できた作品の中身を配信側へ渡してから応答する。 */
async function respond(
  sketch: Sketch,
  content: GistContent,
  status: number
): Promise<Response> {
  const published = await publishRevision(
    sketch.id,
    content.id,
    content.revision,
    content.files,
    // ETag はこの応答には無い形で来る。次の再検証で埋まる。
    null,
    // 派生はエディタの回の外で作る最初の版。その場で区切る (#679)。
    true,
    { committedAt: content.committedAt }
  );

  return noStore(
    {
      sketch,
      gist: { id: content.id, url: content.url, revision: content.revision },
      files: content.files,
      published,
    },
    status
  );
}
