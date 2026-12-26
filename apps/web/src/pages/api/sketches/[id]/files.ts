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
import { MAX_FILE_COUNT, type SketchFiles } from "@p5stage/shared";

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
  SKETCH_BODY_BYTES,
} from "../../../../lib/http/api";
import {
  buildGistFiles,
  gistDescription,
  replaceableNames,
  unsafeNameChanges,
} from "../../../../lib/sketches/gist-payload";
import { gistPageUrl } from "../../../../lib/sketches/gist-exposure";
import { lastRevision } from "../../../../lib/sketches/gist-outbox";
import {
  chooseSaveRoute,
  syncingKeptNames,
} from "../../../../lib/sketches/push-save-flow";
import { githubOrigins } from "../../../../lib/session/context";
import { studioTieFor } from "../../../../lib/studios/live-tie";
import { isSketchId } from "../../../../lib/sketches/id";
import { licenseTextFor } from "../../../../lib/sketches/license-sync";
import { publishRevision } from "../../../../lib/sketches/publish";
import { getRevision } from "../../../../lib/sketches/revision-store";
import { readRanAt } from "../../../../lib/sketches/run-group";
import {
  conflictOrReceived,
  saveByPush,
} from "../../../../lib/sketches/save-by-push";
import {
  checkManifestOwnership,
  gistDeleted,
  keptFileConflict,
  noStore,
  notFound,
  readBaseRevision,
  readFiles,
  readUrgent,
  revisionRequired,
  syncViewOrNull,
} from "../../../../lib/sketches/save-http";
import {
  gistSaveLimitedResponse,
  reserveGistSave,
} from "../../../../lib/sketches/save-quota";
import {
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

/** 所有者として作品を引く。持ち主でなければ null (「無い」と区別しない)。 */
function ownedSketch(id: string, ownerId: number): Promise<Sketch | null> {
  return getOwnedSketch(env.DB, id, ownerId);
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

export const PUT: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const terms = await requireTermsAccepted(auth.session);
  if ("response" in terms) return terms.response;

  const id = params.id ?? "";
  if (!isSketchId(id)) return notFound();

  const parsed = await readJsonBody(request, SKETCH_BODY_BYTES);
  if ("response" in parsed) return parsed.response;

  const read = readFiles(parsed.body);
  if ("response" in read) return read.response;

  const sketch = await ownedSketch(id, auth.session.user.id);
  if (sketch === null) return notFound();
  if (sketch.gistDeletedAt !== null) return gistDeleted();
  const unsupported = refuseUnsupported(sketch.requiredFeature, "sketch");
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
        [{ files: read.files, saveId }],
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
      const ageMs = (parsed.body as { ageMs?: unknown }).ageMs;
      const saved = await saveByPush({
        sketch,
        gistId,
        authorLogin: auth.session.user.login,
        runs: [
          {
            files: read.files,
            license,
            saveId,
            ranAt: readRanAt(ageMs, Date.now()),
          },
        ],
        baseRevision,
        urgent: readUrgent(parsed.body),
      });
      return saved instanceof Response ? saved : saved.response;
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
      ? await getRevision(
          { db: env.DB, bucket: env.CONTENT },
          sketch.gistId,
          sketch.currentRevision
        )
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
    revision === null
      ? null
      : await getRevision(
          { db: env.DB, bucket: env.CONTENT },
          gistId,
          revision
        );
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
  const unsupported = refuseUnsupported(sketch.requiredFeature, "sketch");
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
