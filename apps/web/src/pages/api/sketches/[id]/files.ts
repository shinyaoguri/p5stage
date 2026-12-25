/**
 * 作品の中身 (ファイル一式) の読み書き。
 *
 * 正本は作者自身の Gist で、ここはその代理をするエンドポイント (ADR 0002 / 0010)。D1 に入るのは
 * `gist_id` だけで、コードは通り過ぎるだけ。
 *
 * **どちらも所有者に限る**。閲覧者への配信は別経路 (D1 のポインタ → R2 の不変
 * オブジェクト — ADR 0011) が受け持つ。ここを匿名に開けると、閲覧のたびに
 * GitHub を叩く形に戻ってしまう。
 *
 * **Gist が GitHub 側で消えた作品は凍結する** (ADR 0026)。消えたと確定したらフラグを立て、
 * 以後の保存は GitHub へ行かずに 409 `gist_deleted` で断る。読み込みは R2 に残る
 * 最後の版を返す (エディタはそれを読み取り専用で見せ、新しいスケッチへ持ち出させる)。
 */

import { refuseUnsupported } from "../../../../lib/release/required-feature";
import {
  gistScope,
  discardNewGist,
  matchesGist,
} from "../../../../lib/sketches/gist-binding";
import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";
import {
  isReservedFileName,
  LICENSE_FILE,
  MAX_FILE_COUNT,
  MAX_USER_FILE_COUNT,
  parseSketchFiles,
  validateSketchFiles,
  type SketchFiles,
} from "@p5stage/shared";

import {
  checkManifest,
  unclaimedMessage,
} from "../../../../lib/assets/manifest-check";
import { unclaimedDigests } from "../../../../lib/assets/store";
import {
  createGist,
  fetchGist,
  GistError,
  updateGist,
  type GistRevision,
} from "../../../../lib/github/gist";
import {
  confirmGistGone,
  isGistNotFound,
} from "../../../../lib/github/gist-gone";
import { fromGistError } from "../../../../lib/github/gist-http";
import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
  requireTermsAccepted,
} from "../../../../lib/http/api";
import {
  buildGistFiles,
  gistDescription,
  replaceableNames,
  unsafeNameChanges,
  unsavableFileNames,
} from "../../../../lib/sketches/gist-payload";
import { gistPageUrl } from "../../../../lib/sketches/gist-exposure";
import { lastRevision } from "../../../../lib/sketches/gist-outbox";
import {
  chooseSaveRoute,
  commitPushedRevision,
  deliverPushedRevision,
  readSyncView,
  syncingKeptNames,
  type SyncView,
} from "../../../../lib/sketches/push-save-flow";
import type { SyncSignal } from "../../../../lib/sketches/gist-sync-queue";
import { githubOrigins } from "../../../../lib/session/context";
import { studioTieFor } from "../../../../lib/studios/live-tie";
import { isSketchId } from "../../../../lib/sketches/id";
import { licenseTextFor } from "../../../../lib/sketches/license-sync";
import { publishRevision } from "../../../../lib/sketches/publish";
import { getRevision } from "../../../../lib/sketches/revision-store";
import {
  gistSaveLimitedResponse,
  reserveGistSave,
} from "../../../../lib/sketches/save-quota";
import {
  findReceivedSave,
  readSaveId,
  recordReceivedSave,
} from "../../../../lib/sketches/save-receipts";
import type { Sketch } from "../../../../lib/sketches/sketch";
import {
  describeParent,
  type SketchAboutParent,
} from "../../../../lib/sketches/sketch-about";
import {
  attachGist,
  getListingHold,
  getOwnedSketch,
  getSketchWithOwner,
  listTagsForSketch,
  markGistDeleted,
} from "../../../../lib/sketches/store";

export const prerender = false;

/** 見つからない。**他人のものだった場合もこれを返す** (存在を漏らさない)。 */
function notFound(): Response {
  return jsonError(404, "not_found", "作品が見つかりません");
}

/** 凍結した作品への保存を断る。GitHub には行かない。 */
function gistDeleted(): Response {
  return jsonError(
    409,
    "gist_deleted",
    "GitHub 上で Gist が削除されたため、この作品はもう編集できません。続けるには新しいスケッチを作ってください"
  );
}

/**
 * 404 を受けた。もう一度取りに行って、本当に消えていれば作品を凍結する。
 *
 * 凍結したら true。確かめ直しで読めた・別の理由で失敗したなら false で、
 * そのときは「今は GitHub に届かない」として扱う (凍結は取り消せないので慎重に倒す)。
 */
async function freezeIfGone(
  apiOrigin: string,
  token: string,
  sketch: Sketch,
  gistId: string
): Promise<boolean> {
  const gone = await confirmGistGone(() => fetchGist(apiOrigin, token, gistId));
  if (!gone) return false;
  await markGistDeleted(env.DB, sketch.id, Date.now());
  return true;
}

/** 凍結の確定に至らなかった 404。いまは GitHub に届かないものとして返す。 */
function gistUnreachable(): Response {
  return jsonError(
    502,
    "github_unavailable",
    "GitHub から Gist を読めませんでした。少し時間をおいて保存し直してください"
  );
}

/**
 * 編集元の版が今の Gist と違う (#664)。書き込まずに断る。
 *
 * 古い版の上で書いた一式をそのまま送ると、その後に別のタブや GitHub で足された
 * ファイルが「エディタで消したもの」に見えて Gist から消える。今の版を返し、手元の編集と
 * 突き合わせてから送り直させる (エディタの `mergeSketchFiles`)。
 */
function revisionConflict(currentRevision: string): Response {
  return Response.json(
    {
      error: "revision_conflict",
      message:
        "別のタブか GitHub で、この作品が先に保存されました。最新の版と合わせてから保存し直してください",
      currentRevision,
    },
    { status: 409, headers: { "Cache-Control": "private, no-store" } }
  );
}

/**
 * 編集元の版が食い違った保存への答え。同じ ID の保存を受け取り済みなら、応答だけが失われた
 * 送り直しなので、前にできた版を返す (#1228)。版は足さず、保存の上限にも数えない。
 *
 * Gist へ後から送る経路では、配信の版を進める所と送り手を起こす所もやり直す。前の要求が、版を
 * 受け取った後に途中で終わっていることがある。どちらも二度目は何も変えない。
 */
async function conflictOrReceived(
  sketch: Sketch,
  gistId: string,
  authorLogin: string,
  files: SketchFiles,
  saveId: string | null,
  currentRevision: string
): Promise<Response> {
  const received = await findReceivedSave(env.DB, gistId, saveId);
  if (received === null) return revisionConflict(currentRevision);

  const sync = await syncViewOrNull(sketch.ownerId, gistId);
  if (sync !== null) {
    await deliverPushedRevision(
      sketch,
      { revision: received.revision, committedAt: received.createdAt },
      files,
      false
    );
  }
  return noStore({
    sketch: {
      ...sketch,
      listingHold: await getListingHold(env.DB, sketch.id),
    },
    gist: {
      id: gistId,
      url: gistPageUrl(authorLogin, gistId),
      revision: received.revision,
      // 直接書く経路の台帳の時刻は、GitHub で版ができた時刻ではない。
      committedAt: sync === null ? null : received.createdAt,
    },
    published: true,
    ...(sync === null ? {} : { sync }),
  });
}

/**
 * 編集元の版を添えずに来た保存 (#664)。版の分からない一式で差分を作ると、知らない
 * ファイルを消してしまうので受けない。添えないのは、この変更より前に読み込んだ
 * エディタだけ (編集は下書きに残っている)。
 */
function revisionRequired(): Response {
  return jsonError(
    400,
    "revision_required",
    "エディタが古いままです。ページを読み込み直してください (編集は下書きに残っています)"
  );
}

/** 本文の `baseRevision`。無い・文字列でなければ null。 */
function readBaseRevision(body: unknown): string | null {
  const value = (body ?? {}) as { baseRevision?: unknown };
  return typeof value.baseRevision === "string" && value.baseRevision !== ""
    ? value.baseRevision
    : null;
}

/**
 * 作者の明示の保存か (#1017)。エディタが付ける。Gist へ後から送る保存では、その版を急ぎにして
 * 間隔を待たずに送る。PATCH の経路では使わない (その場で Gist へ書く)。
 */
function readUrgent(body: unknown): boolean {
  return (body as { urgent?: unknown } | null)?.urgent === true;
}

function noStore(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

/** 所有者として作品を引く。持ち主でなければ null (「無い」と区別しない)。 */
function ownedSketch(id: string, ownerId: number): Promise<Sketch | null> {
  return getOwnedSketch(env.DB, id, ownerId);
}

/** 本文から保存するファイル構成を取り出す。読めなければ理由を返す。 */
function readFiles(
  body: unknown
): { files: SketchFiles } | { response: Response } {
  const source = (body ?? {}) as { files?: unknown };
  const files = parseSketchFiles(source.files);
  if (files === null) {
    return {
      response: jsonError(400, "invalid_files", "ファイル構成が不正です"),
    };
  }

  const errors = validateSketchFiles(files);
  if (errors.length > 0) {
    return { response: jsonError(400, "invalid_files", errors.join(" / ")) };
  }

  // `LICENSE` は p5stage が D1 のライセンスから書き出すコピー (#289 / ADR 0044)。作者の
  // ファイルとして受けると、次の保存でそのコピーに上書きされて黙って消える。
  const reserved = Object.keys(files).filter(isReservedFileName);
  if (reserved.length > 0) {
    return {
      response: jsonError(
        400,
        "reserved_file_name",
        `${reserved.join(", ")} は p5stage が作品のライセンスを書く名前 (${LICENSE_FILE}) と重なります。名前を変えてください`
      ),
    };
  }

  // `LICENSE` の 1 ファイル分を空けておく。Gist API が返すのは 300 ファイルまでで、利用者の
  // ファイルで埋めると `LICENSE` と合わせて読み出しからあふれる。ライセンスが未指定の作品
  // (`LICENSE` を書かない) でも同じ上限にする — 後から選んだ途端に保存できなくなるより、
  // 上限が 1 つ低い方が分かりやすい。
  if (Object.keys(files).length > MAX_USER_FILE_COUNT) {
    return {
      response: jsonError(
        400,
        "invalid_files",
        `ファイル数が上限 (${MAX_USER_FILE_COUNT}) を超えています: ${Object.keys(files).length}`
      ),
    };
  }

  // Gist は中身が空・空白だけのファイルを受け付けない (ADR 0010)。
  const unsavable = unsavableFileNames(files);
  if (unsavable.length > 0) {
    return {
      response: jsonError(
        400,
        "empty_file",
        `中身が空のファイルは保存できません: ${unsavable.join(", ")}`
      ),
    };
  }

  return { files };
}

/**
 * アセットの一覧 (assets.json) を確かめる (Phase 3-2)。断るなら応答を返す。
 *
 * 保存できてしまうと**正本の Gist に壊れたまま残る**ので、GitHub へ送る前に見る。
 * 参照している blob を持ち込んでいるかは台帳に聞く — 所有していない blob を
 * 参照できると、クォータを使わずにアセットを持つ作品が作れてしまう (ADR 0003 の補足)。
 */
async function checkManifestOwnership(
  userId: number,
  files: SketchFiles
): Promise<Response | null> {
  const check = checkManifest(files);
  if (check.kind === "absent") return null;
  if (check.kind === "invalid") {
    return jsonError(400, "invalid_manifest", check.message);
  }

  const unclaimed = await unclaimedDigests(env.DB, userId, check.digests);
  if (unclaimed.length > 0) {
    return jsonError(400, "unknown_asset", unclaimedMessage(unclaimed.length));
  }
  return null;
}

/**
 * 初回。Gist を作って作品に紐付ける。
 *
 * `license` は `LICENSE` に書く中身 (`licenseTextFor`)。
 */
async function createAndAttach(
  apiOrigin: string,
  sketch: Sketch,
  token: string,
  files: SketchFiles,
  license: string
): Promise<{ revision: GistRevision } | { response: Response }> {
  const scope = gistScope();
  const revision = await createGist({
    ownerId: sketch.ownerId,
    apiOrigin,
    token,
    files: buildGistFiles(files, {
      title: sketch.title,
      license,
      aiInvolvement: sketch.aiInvolvement,
    }),
    description: gistDescription(sketch.title),
    // **Gist は常に secret** (#165)。作品が公開か限定公開かは p5stage 側
    // (`visibility`) だけで決め、いつでも変えられる。Gist を公開にすると、限定公開に
    // 変えたときに GitHub 上だけ公開のまま残る (GitHub は後から secret に戻せない)。
    isPublic: false,
  });

  const attached = await attachGist(
    env.DB,
    sketch.id,
    sketch.ownerId,
    revision.id,
    Date.now(),
    scope
  );
  if (attached) return { revision };

  // 別タブが先に紐付けた。こちらが作った Gist は行き場が無いので片付ける
  // (残すと利用者の GitHub に誰も辿れない Gist が溜まる)。
  await discardNewGist(env.DB, apiOrigin, token, revision.id);
  return {
    response: jsonError(
      409,
      "already_attached",
      "別のタブで先に保存されました。読み込み直してください"
    ),
  };
}

/**
 * 2 回目以降。今の Gist との差分を作って PATCH する。
 *
 * `LICENSE` は保存のたびに書き直す (`license`)。作者が GitHub 側で消したり書き換えたり
 * しても、次の保存で CC BY 4.0 の表記に戻る。
 *
 * **編集元の版 (`baseRevision`) が今の版と違えば書かない** (#664)。差分は「今 Gist に
 * あって送られてこなかった名前を消す」なので、古い版の上で書いた一式で作ると、その後に
 * 足されたファイルまで消える。読み直してから PATCH するまでの間に別の保存が割り込んでも、
 * 消すのは読み直した時点にあった名前だけで、その間に足された名前は PATCH が残す。
 * 残るのは同じファイルを同時に書いたときの後勝ちだけ (Gist API に条件付きの PATCH は無い)。
 */
async function updateAttached(
  apiOrigin: string,
  sketch: Sketch,
  gistId: string,
  token: string,
  files: SketchFiles,
  license: string,
  baseRevision: string
): Promise<
  | { revision: GistRevision }
  | { conflict: string }
  | { limited: number }
  | { kept: readonly string[] }
  | { unsafe: readonly string[] }
> {
  // 今 Gist にあるファイル名を先に見る。PATCH は**送らなかったファイルを残す**ので、
  // これが無いとエディタで消したファイルが Gist に残り、次に開くと甦る。
  // ここは所有者の保存経路なので条件付き GET にしない。差分を作るには
  // 「今 Gist にある名前」が要り、304 では手に入らない。
  const current = await fetchGist(apiOrigin, token, gistId, sketch.ownerId);
  if (current.revision !== baseRevision) return { conflict: current.revision };

  // 中身を読めずに Gist に残しているファイルを上書きしない (#1187)。push の経路と同じ。
  const kept = current.truncated.filter((name) => Object.hasOwn(files, name));
  if (kept.length > 0) return { kept };

  // 一覧に載りきらない Gist では、下の差分が載っていないファイルを巻き込みうる (#1192)。
  const unsafe = unsafeNameChanges(files, current);
  if (unsafe.length > 0) return { unsafe };

  // 利用者ごとの保存の上限 (#960 / ADR 0148)。数えるのは PATCH を送る直前。競合で
  // 断った保存は GitHub に何も作っていないので数えない。
  const quota = await reserveGistSave(env.DB, sketch.ownerId, Date.now());
  if (!quota.ok) return { limited: quota.retryAfterSeconds };

  const revision = await updateGist({
    ownerId: sketch.ownerId,
    apiOrigin,
    token,
    gistId,
    files: buildGistFiles(files, {
      title: sketch.title,
      previousNames: replaceableNames(current),
      previousTitleFiles: current.titleFiles,
      unreadableNames: current.truncated,
      license,
      aiInvolvement: sketch.aiInvolvement,
    }),
    description: gistDescription(sketch.title),
  });

  // 一覧の並び (`updated_at`) は動かさない。編集の回の途中の保存は作者以外に見せないので、
  // 並びだけが動くと中身の変わっていない顔が上がってくる。並びは区切りで進める (#679 —
  // `sealEdit`)。
  return { revision };
}

/**
 * Gist へ後から送る作品の同期の様子 (#1041)。応答の `sync` に載せ、エディタが保存のボタンの
 * 説明に、作者の操作が要るときの案内を出す (#1188)。**読めなくても保存・読み込みは成功にする** — 版は控えに
 * 残っていて、エディタは様子を出さないだけ。
 */
async function syncViewOrNull(
  ownerId: number,
  gistId: string,
  signal: SyncSignal | null = null
): Promise<SyncView | null> {
  try {
    return await readSyncView(ownerId, gistId, signal);
  } catch (error) {
    console.error("Gist への同期の様子を読めませんでした", gistId, error);
    return null;
  }
}

/**
 * 中身を読めずに Gist に残しているファイルと同じ名前の保存 (#1020 / #1187)。エディタはその
 * 中身を持たないので、どちらを残すかを黙って決めずに、名前を変えてもらう。
 *
 * 新しく作ったファイルのほか、画像を base64 の文字列として読んでいた頃 (#1187 より前) から
 * 開いているエディタや下書きもここに当たる。
 */
function keptFileConflict(names: readonly string[]): Response {
  return jsonError(
    400,
    "kept_file",
    `Gist にある、読み込めないファイル (大きすぎるか、テキストでないもの) と同じ名前では保存できません。名前を変えるか削除してください: ${names.join(", ")}`
  );
}

/**
 * ファイルが 300 を超えて一覧に載りきらない Gist で、ファイル名の顔ぶれが変わる保存
 * (#1192 / ADR 1192)。載っていないファイルを失いうるので断る。
 */
function fileListIncomplete(names: readonly string[]): Response {
  // 直す手がかりになる分だけ見せる (古い下書きでは何百と食い違いうる)。
  const shown =
    names.slice(0, 5).join(", ") + (names.length > 5 ? " ほか" : "");
  return jsonError(
    400,
    "file_list_incomplete",
    `Gist のファイルが ${MAX_FILE_COUNT} を超えているため、ファイルの追加・削除・名前の変更は保存できません。元に戻すか、GitHub で ${MAX_FILE_COUNT} 以下に減らしてから開き直してください: ${shown}`
  );
}

/** コピーを書けず、版をどこにも残せなかった。Gist へ後から送る保存 (#1014) だけが返す。 */
function revisionUnstored(): Response {
  return jsonError(
    503,
    "save_unavailable",
    "保存できませんでした。少し時間をおいて保存し直してください"
  );
}

/**
 * Gist へ後から送る保存 (#1014 / ADR 0153)。GitHub は叩かず、版を R2・台帳・控えに書いて
 * 作者の DO を起こす。応答の形は PATCH の経路と同じで、同期の様子 (`sync` — #1041) を足す。
 * エディタは `sync` を見て、止まった・ログインし直しが要るときだけ保存のボタンの説明で案内し、
 * 届くまで確かめ直す。
 *
 * 保存の上限 (#960 / ADR 0148) は PATCH の経路と同じく、編集元を比べた後・書く直前に数える。
 * 数はこの経路だけで別に持つ (#1228)。
 */
async function saveByPush(
  sketch: Sketch,
  gistId: string,
  authorLogin: string,
  files: SketchFiles,
  license: string,
  baseRevision: string,
  urgent: boolean,
  saveId: string | null
): Promise<Response> {
  const conflict = (currentRevision: string) =>
    conflictOrReceived(
      sketch,
      gistId,
      authorLogin,
      files,
      saveId,
      currentRevision
    );
  const last = await lastRevision(env.DB, gistId);
  if (last !== null && last !== baseRevision) return conflict(last);

  const quota = await reserveGistSave(
    env.DB,
    sketch.ownerId,
    Date.now(),
    "push"
  );
  if (!quota.ok) {
    return gistSaveLimitedResponse(quota.retryAfterSeconds, "push");
  }

  let result;
  try {
    result = await commitPushedRevision({
      sketch,
      gistId,
      authorLogin,
      files,
      license,
      baseRevision,
      urgent,
      saveId,
    });
  } catch (error) {
    console.error("版を控えに積めませんでした", sketch.id, error);
    return revisionUnstored();
  }
  // 同じ保存が同時に 2 つ来たときは、控えに載った方の版を返す。
  if (result.kind === "conflict") return conflict(result.currentRevision);
  if (result.kind === "kept_conflict") {
    return keptFileConflict(result.names);
  }
  return noStore({
    sketch: {
      ...sketch,
      listingHold: await getListingHold(env.DB, sketch.id),
    },
    gist: {
      id: gistId,
      url: gistPageUrl(authorLogin, gistId),
      revision: result.revision,
      committedAt: result.committedAt,
    },
    published: true,
    sync: await syncViewOrNull(sketch.ownerId, gistId, result.signal),
  });
}

export const PUT: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const terms = await requireTermsAccepted(auth.session);
  if ("response" in terms) return terms.response;

  const id = params.id ?? "";
  if (!isSketchId(id)) return notFound();

  const parsed = await readJsonBody(request);
  if ("response" in parsed) return parsed.response;

  const read = readFiles(parsed.body);
  if ("response" in read) return read.response;

  const sketch = await ownedSketch(id, auth.session.user.id);
  if (sketch === null) return notFound();
  if (sketch.gistDeletedAt !== null) return gistDeleted();
  const unsupported = refuseUnsupported(sketch.requiredFeature, "作品");
  if (unsupported !== null) return unsupported;

  const manifest = await checkManifestOwnership(
    auth.session.user.id,
    read.files
  );
  if (manifest !== null) return manifest;

  const apiOrigin = githubOrigins().api;

  // R2 のコピー (`publishRevision`) には載せない。`LICENSE` は作者のファイルではなく、
  // 配信用のコピーは Gist から読み直すときも `parseGistContent` が外した姿で作られる。
  const license = await licenseTextFor(
    env.DB,
    url.origin,
    sketch,
    auth.session.user.login,
    read.files
  );

  try {
    if (sketch.gistId === null) {
      const created = await createAndAttach(
        apiOrigin,
        sketch,
        auth.session.token,
        read.files,
        license
      );
      if ("response" in created) return created.response;
      const published = await publishRevision(
        sketch.id,
        created.revision.id,
        created.revision.revision,
        read.files,
        // ETag は保存の応答には無い形で来る。次の再検証で埋まる。
        null,
        // エディタの保存は編集の回の途中。区切りが付くまで作者以外に見せない (#679)。
        false,
        { committedAt: created.revision.committedAt }
      );
      return noStore({
        sketch: {
          ...sketch,
          gistId: created.revision.id,
          listingHold: await getListingHold(env.DB, sketch.id),
        },
        gist: created.revision,
        published,
      });
    }

    // Gist が紐付いた作品の保存には、どの版の上で書いたかが要る (#664)。初回 (上の分岐) は
    // 比べる版が無いので見ない — 二重の初回は `attachGist` が断る。
    const baseRevision = readBaseRevision(parsed.body);
    if (baseRevision === null) return revisionRequired();
    const { gistId } = sketch;
    const saveId = readSaveId(parsed.body);
    const conflict = (currentRevision: string) =>
      conflictOrReceived(
        sketch,
        gistId,
        auth.session.user.login,
        read.files,
        saveId,
        currentRevision
      );

    // 同期を始めた Gist (と、始める利用者) は Gist を書かずに版を控えに積む (#1014)。
    const route = await chooseSaveRoute(
      sketch,
      sketch.gistId,
      apiOrigin,
      auth.session.token,
      baseRevision
    );
    if (route.kind === "conflict") {
      return await conflict(route.currentRevision);
    }
    if (route.kind === "push") {
      return await saveByPush(
        sketch,
        sketch.gistId,
        auth.session.user.login,
        read.files,
        license,
        baseRevision,
        readUrgent(parsed.body),
        saveId
      );
    }

    const updated = await updateAttached(
      apiOrigin,
      sketch,
      sketch.gistId,
      auth.session.token,
      read.files,
      license,
      baseRevision
    );
    if ("conflict" in updated) return await conflict(updated.conflict);
    if ("kept" in updated) return keptFileConflict(updated.kept);
    if ("unsafe" in updated) return fileListIncomplete(updated.unsafe);
    if ("limited" in updated) return gistSaveLimitedResponse(updated.limited);
    const { revision } = updated;
    const published = await publishRevision(
      sketch.id,
      sketch.gistId,
      revision.revision,
      read.files,
      null,
      false,
      // 保存同士は世代で比べる (#778)。後から終わった古い保存が新しい版を戻さない。
      { committedAt: revision.committedAt }
    );
    await recordReceivedSave(env.DB, gistId, revision.revision, saveId);
    // 一覧に載せない理由は版と一緒に書き直されている (#551)。保存の前に読んだ行の値は古い。
    return noStore({
      sketch: {
        ...sketch,
        listingHold: await getListingHold(env.DB, sketch.id),
      },
      gist: revision,
      published,
    });
  } catch (error) {
    if (isGistNotFound(error) && sketch.gistId !== null) {
      const frozen = await freezeIfGone(
        apiOrigin,
        auth.session.token,
        sketch,
        sketch.gistId
      );
      return frozen ? gistDeleted() : gistUnreachable();
    }
    if (error instanceof GistError) return fromGistError(error);
    throw error;
  }
};

/**
 * 「情報」の行のうち、作品の行 (`sketch`) だけでは描けない値 (#541 / ADR 0083)。
 *
 * 作者の login は開いている本人 (所有者しかここへ来ない)。派生元は作品ページと同じ
 * 出し分け (`describeParent`) を通してから渡す — 限定公開の親の URL は作者にも出さない
 * (作品ページの姿とそろえる)。
 */
interface SketchAboutExtra {
  readonly ownerLogin: string;
  readonly parent: SketchAboutParent | null;
  /**
   * スタジオに結び付いた作品か (#858 / ADR 0131 — ADR 0090 決定 2 の線)。限定公開でも、
   * 所属者にだけ見せるライブを始められるかをエディタが決めるのに使う。公開範囲を後から
   * 変えても使えるよう、公開範囲を問わずに返す。
   */
  readonly studioTied: boolean;
  /**
   * 「作業中を見せ合う」コレクションで結び付いた作品か (#859 / ADR 0131 決定 7)。真なら
   * エディタで開いている間は所属者に見え、エディタは「この回はスタジオに見せない」を出す。
   */
  readonly studioShared: boolean;
}

async function aboutExtra(
  sketch: Sketch,
  ownerLogin: string
): Promise<SketchAboutExtra> {
  const forkedFrom = sketch.forkedFromSketchId;
  const [parent, tie] = await Promise.all([
    forkedFrom === null
      ? null
      : getSketchWithOwner(env.DB, forkedFrom).then(describeParent),
    studioTieFor(env.DB, sketch, sketch.ownerId),
  ]);
  return {
    ownerLogin,
    parent,
    studioTied: tie.tied,
    studioShared: tie.shared,
  };
}

/**
 * 凍結した作品の中身。R2 に残る最後の版を返す。
 *
 * `gist` は返さない (もう存在しない Gist へのリンクを出させない)。コピーが無ければ
 * `files` も null になるが、凍結は `sketch.gistDeletedAt` が伝える。
 */
async function frozenContent(
  sketch: Sketch,
  tags: readonly string[],
  about: SketchAboutExtra
) {
  const files =
    sketch.gistId !== null && sketch.currentRevision !== null
      ? await getRevision(env.CONTENT, sketch.gistId, sketch.currentRevision)
      : null;
  return noStore({
    sketch,
    tags,
    about,
    gist: null,
    files,
    truncated: [],
    // Gist に届かないまま残った版があれば、エディタの帯が取り出す画面へ案内する (#1226)。
    sync:
      sketch.gistId === null
        ? null
        : await syncViewOrNull(sketch.ownerId, sketch.gistId),
  });
}

/**
 * Gist へ後から送る作品の中身 (#1014)。最後の版 (控えの末尾、無ければ Gist に届いた先端) を
 * R2 のコピーから返す。エディタはこの版を編集元にする。
 *
 * コピーは版を受け取る前に必ず書いているので、無いのは R2 の不調。中身を欠いたまま開かせると、
 * 次の保存で作品が空になるので断る。
 */
async function pushedContent(
  sketch: Sketch,
  gistId: string,
  tags: readonly string[],
  about: SketchAboutExtra,
  ownerLogin: string,
  kept: readonly string[]
): Promise<Response> {
  const revision = await lastRevision(env.DB, gistId);
  const files =
    revision === null ? null : await getRevision(env.CONTENT, gistId, revision);
  if (revision === null || files === null) {
    return jsonError(
      503,
      "content_unavailable",
      "作品の中身を読めませんでした。少し時間をおいて開き直してください"
    );
  }
  return noStore({
    sketch,
    tags,
    about,
    gist: { id: gistId, url: gistPageUrl(ownerLogin, gistId), revision },
    files,
    // コピーに載らない、中身を読めずに Gist に残しているファイル (#1020)。
    truncated: kept,
    // 開いた時点の未同期の版と止めた理由 (#1041)。止まっていればエディタが案内する。
    sync: await syncViewOrNull(sketch.ownerId, gistId),
  });
}

export const GET: APIRoute = async ({ request, params }) => {
  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const id = params.id ?? "";
  if (!isSketchId(id)) return notFound();

  const sketch = await ownedSketch(id, auth.session.user.id);
  if (sketch === null) return notFound();
  const unsupported = refuseUnsupported(sketch.requiredFeature, "作品");
  if (unsupported !== null) return unsupported;

  // タグは別の表なので作品と一緒には出てこない (Phase 5)。エディタは開いた時点の
  // タグを入力欄の初期値にするので、中身と一緒に渡してリクエストを増やさない。
  const tags = await listTagsForSketch(env.DB, id);
  const about = await aboutExtra(sketch, auth.session.user.login);

  // 器だけ作って一度も保存していない状態。エラーではない。
  if (sketch.gistId === null) {
    return noStore({
      sketch,
      tags,
      about,
      gist: null,
      files: null,
      truncated: [],
    });
  }

  if (sketch.gistDeletedAt !== null) return frozenContent(sketch, tags, about);
  if (!(await matchesGist(env.DB, sketch))) return gistUnreachable();

  // 同期を始めた Gist は最新の版より遅れうるので、最後の版を R2 のコピーから開く (#1014)。
  const kept = await syncingKeptNames(sketch.gistId);
  if (kept !== null) {
    return pushedContent(
      sketch,
      sketch.gistId,
      tags,
      about,
      auth.session.user.login,
      kept
    );
  }

  const apiOrigin = githubOrigins().api;
  try {
    const content = await fetchGist(
      apiOrigin,
      auth.session.token,
      sketch.gistId,
      sketch.ownerId
    );
    return noStore({
      sketch,
      tags,
      about,
      gist: { id: content.id, url: content.url, revision: content.revision },
      files: content.files,
      // 中身を読めなかったファイルは名前だけ返す。黙って欠けた状態で
      // 編集させると、次の保存でその中身が失われる。
      truncated: content.truncated,
      // 名前も分からないファイルが Gist に残っている (#1192)。
      fileListIncomplete: content.fileListIncomplete,
    });
  } catch (error) {
    if (isGistNotFound(error)) {
      const frozen = await freezeIfGone(
        apiOrigin,
        auth.session.token,
        sketch,
        sketch.gistId
      );
      if (!frozen) return gistUnreachable();
      return frozenContent(
        { ...sketch, gistDeletedAt: Date.now() },
        tags,
        about
      );
    }
    if (error instanceof GistError) return fromGistError(error);
    throw error;
  }
};
