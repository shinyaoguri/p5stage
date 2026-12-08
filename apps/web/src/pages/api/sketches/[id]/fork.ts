/**
 * 作品をフォークする (Phase 4-3 / #44 / ADR 0018)。
 *
 * 作品から作品を作る経路。D1 には**系譜を刻んだ新しい作品**ができ、GitHub 側では
 * 相手によって違うことをする — 他人の Gist なら fork API (`Forked from` が付き、
 * blob も共有される)、自分の Gist なら新規作成 (**自分の Gist は自分で fork
 * できない** — #44)。系譜の正本はこちら側で、GitHub のリンクはボーナス。
 *
 * 分岐は **Gist の持ち主**で取る。回避したい制約は GitHub 側のものであって、
 * D1 の所有ではない。
 *
 * **GitHub に何かを作る前に、親の Gist を 1 回読む。** 検証もクォータの判定も
 * 手前で済ませ、断るときに利用者のアカウントへフォーク済みの Gist を残さない。
 * 読んだ版の SHA がそのまま `forked_from_revision` になる (D1 の
 * `current_revision` で代用すると、作者が GitHub 側で直接編集していたときに
 * 実際に複製した版とは違う SHA を刻む)。
 *
 * **派生のライセンスは親のライセンスで縛る** (#289 / ADR 0044 の決定 4)。本文の
 * `{ license }` で選べ (省略可。本文そのものが無くてもよい)、選べる範囲の外なら GitHub に
 * 何かを作る前に 422 で断る。自分の作品からの派生は親との間では縛らない (権利者が同じ)
 * が、親自身が今変えられる範囲 (系譜をさかのぼった先の他人の作品からの縛り) は引き継ぐ。
 * 「自分の作品か」は **D1 の所有**で決める — 経路 (fork / copy) を分ける Gist の持ち主とは別の
 * 問いで、権利の話は p5stage 上の作者で決まる。できた Gist には `LICENSE` を書き、
 * 元の作者・元作品・元のライセンスを残す。
 */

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
  deleteGist,
  fetchGist,
  forkGist,
  GistError,
  type GistContent,
} from "../../../../lib/github/gist";
import { fromGistError } from "../../../../lib/github/gist-http";
import {
  jsonError,
  rejectForeignOrigin,
  requireSession,
  requireTermsAccepted,
} from "../../../../lib/http/api";
import { generateSketchId } from "../../../../lib/sketches/id";
import { githubOrigins } from "../../../../lib/session/context";
import {
  decideForkLicense,
  planSketchFork,
  type ForkRejectionReason,
} from "../../../../lib/sketches/fork";
import {
  buildGistFiles,
  gistDescription,
  titleFileName,
} from "../../../../lib/sketches/gist-payload";
import { isSketchId } from "../../../../lib/sketches/id";
import {
  forkLicenseChoices,
  isLicense,
  licenseFileContent,
  licenseOptions,
  type ForkLicenseParent,
  type License,
} from "../../../../lib/sketches/license";
import {
  licenseFileParent,
  licenseSketchUrl,
  writeGistLicense,
} from "../../../../lib/sketches/license-sync";
import { publishRevision } from "../../../../lib/sketches/publish";
import type { Sketch } from "../../../../lib/sketches/sketch";
import {
  copyTags,
  createSketchFromGist,
  getLicenseBoundary,
  getSketchByGistId,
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

/**
 * 本文から選んだライセンスを読む。`undefined` は「選んでいない」(既定に任せる)。
 *
 * **本文が空でもよい。** 派生のボタンは本文なしで POST してきた (ライセンスを選ぶ画面は
 * 後から足す)。`readJsonBody` は空の本文を壊れた JSON として 400 にするので、ここだけ
 * 自前で読む。null は「未指定のまま」の明示で、未指定の親からの派生でだけ通る。
 */
async function readLicenseChoice(
  request: Request
): Promise<{ license: License | null | undefined } | { response: Response }> {
  const text = await request.text();
  if (text.trim() === "") return { license: undefined };

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return {
      response: jsonError(400, "invalid_body", "本文を解釈できませんでした"),
    };
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { response: jsonError(400, "invalid_body", "本文が不正です") };
  }

  const license = (body as { license?: unknown }).license;
  if (license === undefined || license === null || isLicense(license)) {
    return { license };
  }
  return {
    response: jsonError(400, "invalid_input", "ライセンスの指定が不正です"),
  };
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

  const choice = await readLicenseChoice(request);
  if ("response" in choice) return choice.response;

  // 作者込みで引く。子の `LICENSE` に元の作者を書く。
  const parent = await getSketchWithOwner(env.DB, id);
  if (parent === null) return notFound();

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

  let source: GistContent;
  try {
    // 読むのは閲覧者のトークン。公開 Gist も secret gist も、ID を知っていれば
    // 読める (作品ページを開ける条件と同じ強度 — ADR 0018)。
    source = await fetchGist(
      githubOrigins().api,
      auth.session.token,
      parent.gistId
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

  const decision = planSketchFork(source, auth.session.user.id);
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

  // ライセンスの縛り (決定 4) も GitHub に何かを作る前に見る。断るときに、利用者の
  // アカウントへ行き場の無い Gist を残さない。
  //
  // 自分の作品からの派生でも、親自身が今変えられる範囲を引き継ぐ。親の系譜をさかのぼった
  // 先に他人の作品からの派生があれば、その縛りが子にも掛かる (`LicenseBoundary`)。
  const licenseParent: ForkLicenseParent =
    parent.ownerId === auth.session.user.id
      ? {
          kind: "own",
          license: parent.license,
          options: licenseOptions(await getLicenseBoundary(env.DB, parent.id))
            .options,
        }
      : { kind: "other", license: parent.license };
  const decided = decideForkLicense(licenseParent, choice.license);
  if (decided === null) {
    // 今選べる範囲も返す。派生のダイアログは作品ページ (共有キャッシュに載る) の
    // 古い値で選択肢を組んでいることがあり、断るだけでは選び直す先が分からない
    // (行き止まりになる)。ダイアログはこれで選択肢を組み直す。
    const { choices, initial } = forkLicenseChoices(licenseParent);
    return noStore(
      {
        error: "license_not_allowed",
        message:
          "元の作品のライセンスにより、そのライセンスでは派生させられません",
        parentLicense: parent.license,
        choices,
        initial,
      },
      422
    );
  }

  // 作品の ID を先に決める。`LICENSE` に作品の URL (`/s/<id>`) を書くので、Gist に
  // 書く時点で要る。
  const sketchId = generateSketchId();
  const licenseText =
    decided.license === null
      ? null
      : licenseFileContent(
          {
            license: decided.license,
            authorLogin: auth.session.user.login,
            // 子の公開範囲は親に揃える (下)。限定公開なら URL を書かない。
            url: licenseSketchUrl(url.origin, {
              id: sketchId,
              visibility: parent.visibility,
            }),
          },
          // 元のライセンスは今の親の値 (= 子の `forked_from_license`)。
          // 親は削除されていない (`getSketchWithOwner` は tombstone を引かない)。
          licenseFileParent(
            url.origin,
            { ...parent, deletedAt: null },
            parent.license
          )
        );

  // 複製で作る Gist は常に secret (#165)。作品の公開範囲は親に揃える (下)。
  // fork 経路の Gist は GitHub が元に従わせる (元が公開なら公開) ので選べない。
  const isPublic = false;

  let content: GistContent;
  try {
    if (decision.route === "copy") {
      /*
       * 自分の Gist は自分で fork できない (422) ので、新しい Gist を作る (#44)。
       *
       * 中身は**今読んだ親のもの**をそのまま送る。作成の応答は書き込みの形
       * (`history` を持つ) なので、fork のように読み直す必要はない。
       *
       * `source.files` に親の `LICENSE` とタイトルファイルは入っていない
       * (`parseGistContent` が外す)。子の分はここで足す。
       */
      const created = await createGist({
        apiOrigin: githubOrigins().api,
        token: auth.session.token,
        files: buildGistFiles(source.files, {
          title: parent.title,
          license: licenseText,
        }),
        description: gistDescription(parent.title),
        isPublic,
      });
      content = {
        ...created,
        files: source.files,
        truncated: [],
        description: gistDescription(parent.title),
        ownerId: auth.session.user.id,
        isPublic,
        license: licenseText,
        titleFiles: [titleFileName(parent.title)],
      };
    } else {
      const forkedGistId = await forkGist(
        githubOrigins().api,
        auth.session.token,
        parent.gistId
      );

      // GitHub は同じ Gist の二度目の fork に、前にできた fork を返す。それが既に
      // 作品になっていれば、利用者の目的は果たされている。その Gist はその作品の
      // ものなので、`LICENSE` も書き換えず、失敗しても片付けない。
      const existing = await getSketchByGistId(env.DB, forkedGistId);
      if (existing !== null) {
        if (existing.ownerId !== auth.session.user.id) {
          return jsonError(
            409,
            "already_adopted",
            "この Gist は既に別の作品として取り込まれています"
          );
        }
        const current = await fetchGist(
          githubOrigins().api,
          auth.session.token,
          forkedGistId
        );
        return await respond(existing, current, 200);
      }

      // 親のタイトルファイルも付いてくるが、子の作品名は親と同じ (下の
      // `createSketchFromGist`) なので書き直さない。子を改名して保存すれば差し替わる。
      //
      // fork は親の Gist をファイルごと写すので、親の `LICENSE` も付いてくる。子の
      // ライセンスで上書きする。未指定 (null) の子では書かない — 付いてきたのは
      // 未指定の親の作者自身の `LICENSE` (取り込んだ Gist) だけで、コピーした中身の権利は
      // その作者のものなので残す。
      //
      // 書けなかったときも**ここでは Gist を消さない。** GitHub は同じ Gist の二度目の
      // fork に前の fork を返すので、これは利用者が以前から持っている fork かもしれない
      // (p5stage の作品になっていないだけで、利用者が GitHub で手を入れていることもある)。
      // 消さずに失敗を返せば、再試行で同じ fork が返り、既存の子が無いので `LICENSE` を
      // 書き直して作品を作り直せる。
      if (licenseText !== null) {
        await writeGistLicense({
          apiOrigin: githubOrigins().api,
          token: auth.session.token,
          gistId: forkedGistId,
          content: licenseText,
          title: parent.title,
        });
      }

      // fork の応答は読み出しと同じ形ではない (中身も版も入らない) ので、
      // できた Gist を改めて読む。`LICENSE` を書いた後に読むので、版はその後のもの。
      content = await fetchGist(
        githubOrigins().api,
        auth.session.token,
        forkedGistId
      );
    }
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
    // 派生した時点の親のライセンス。親が後から変えても子の縛りは動かない (決定 4)。
    license: parent.license,
  };
  let sketch: Sketch;
  try {
    sketch = await createSketchFromGist(
      env.DB,
      auth.session.user.id,
      {
        title: parent.title,
        description: parent.description,
        // **親に揃える** (#165)。公開範囲は Gist から切り離したので、できた Gist の
        // 公開・secret に引きずられない。経路 (fork / 複製) で結果を変えない。
        // 限定公開の親から公開の作品ができる (意図しない昇格) こともない。
        visibility: parent.visibility,
        license: decided.license,
      },
      content.id,
      content.isPublic,
      Date.now(),
      lineage,
      sketchId
    );
  } catch (error) {
    // GitHub が同じ Gist を返した (再 fork) 場合、`gist_id` の UNIQUE で落ちる。
    // 先にできている作品が自分のものなら、利用者の目的は果たされている。
    const raced = await getSketchByGistId(env.DB, content.id);
    if (raced !== null && raced.ownerId === auth.session.user.id) {
      return await respond(raced, content, 200);
    }

    // 誰からも辿れない Gist を利用者のアカウントに残さない (`createAndAttach` と
    // 同じ後始末)。片付けに失敗しても、伝えるべきは元の失敗の方。
    await discardGist(auth.session.token, content.id);
    throw error;
  }

  // 主題は派生にも引き継ぐ (Phase 5)。要らなければ作者が外せる。失敗しても
  // フォーク自体は成立しているので、ここで作品を巻き戻さない。
  await copyTags(env.DB, parent.id, sketch.id);

  return await respond(sketch, content, 201);
};

/**
 * 作ったばかりの Gist を片付ける。片付けに失敗しても、伝えるべきは元の失敗の方なので
 * ここでは投げない。
 */
async function discardGist(token: string, gistId: string): Promise<void> {
  try {
    await deleteGist(githubOrigins().api, token, gistId);
  } catch {
    /* 元の失敗を投げ直す */
  }
}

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
    null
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
