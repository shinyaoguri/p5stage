/**
 * 作品の中身から、系譜を刻んだ新しい作品を作る。
 *
 * 派生 (`POST /api/sketches/[id]/fork` — ADR 0018) と、競合で止まった Gist の GitHub の側の内容を
 * 別の作品として保存する経路 (`POST /api/sketches/[id]/sync/copy` — #1230) が使う。何を写してよいかは
 * 呼び出し側が先に決める。ここは、素材の計上・上限・`LICENSE`・Gist の作成・作品の行・配信を、
 * どちらの経路でも同じ順で行う。
 */

import { env } from "cloudflare:workers";
import type { SketchFiles } from "@p5stage/shared";

import { quotaError } from "../assets/asset";
import {
  assetUsage,
  blobSizes,
  claimBlobs,
  unclaimedDigests,
} from "../assets/store";
import { createGist, GistError, type GistContent } from "../github/gist";
import { fromGistError } from "../github/gist-http";
import { jsonError } from "../http/api";
import { assertCreatable } from "../limits/creation";
import { checkDailyLimit, creationLimitResponse } from "../limits/response";
import { githubOrigins } from "../session/context";

import { contentFingerprint } from "./fingerprint";
import { discardNewGist, gistScope } from "./gist-binding";
import { buildGistFiles, gistDescription, titleFileName } from "./gist-payload";
import { generateSketchId } from "./id";
import { licenseTextFor } from "./license-sync";
import { publishRevision } from "./publish";
import type { Sketch, Visibility } from "./sketch";
import { copyTags, createSketchFromGist, findOwnCopy } from "./store";

export interface DeriveInput {
  readonly author: { readonly id: number; readonly login: string };
  readonly token: string;
  /** サイトのオリジン。`LICENSE` に作品の URL を書く。 */
  readonly origin: string;
  readonly parent: Pick<Sketch, "id" | "description" | "requiredFeature">;
  /** 写した親の版 (`forked_from_revision`)。 */
  readonly revision: string;
  readonly files: SketchFiles;
  /** `files` が参照する素材の実体 (重複なし)。 */
  readonly digests: readonly string[];
  readonly title: string;
  readonly visibility: Visibility;
  /** 同じ作者が同じ版から作った作品が既にあれば、作らずにそれを返す (#1230)。 */
  readonly once?: boolean;
}

export type DeriveResult =
  | {
      readonly kind: "created";
      readonly sketch: Sketch;
      readonly content: GistContent;
      readonly published: Awaited<ReturnType<typeof publishRevision>>;
    }
  | { readonly kind: "refused"; readonly response: Response }
  /** `once` のときだけ。先に作ってあった作品。 */
  | { readonly kind: "exists"; readonly id: string };

type Refused = Extract<DeriveResult, { readonly kind: "refused" }>;

const refused = (response: Response): Refused => ({
  kind: "refused",
  response,
});

/**
 * 派生する作品のアセットを引き受けられるかを、GitHub や D1 に何かを作る前に決める。
 *
 * 派生は**他人の blob を自分に計上する**唯一の経路 (ADR 0003 の補足が
 * Phase 4 に預けたもの)。台帳に実体が無いものは計上しようがないので断り、
 * 既に自分が持っている分は二重に数えない。計上 (`claimBlobs`) は呼び出し側。
 */
export async function planAssetClaim(
  authorId: number,
  digests: readonly string[]
): Promise<
  { readonly kind: "ok"; readonly unclaimed: readonly string[] } | Refused
> {
  const sizes = await blobSizes(env.DB, digests);
  const missing = digests.filter((digest) => !sizes.has(digest));
  if (missing.length > 0) {
    return refused(
      jsonError(
        422,
        "unknown_asset",
        `元の作品が参照しているアセット ${missing.length} 件が見つからないため、派生させられません`
      )
    );
  }

  const unclaimed = await unclaimedDigests(env.DB, authorId, digests);
  const addedBytes = unclaimed.reduce(
    (total, digest) => total + (sizes.get(digest) ?? 0),
    0
  );
  if (addedBytes > 0) {
    const over = quotaError(addedBytes, await assetUsage(env.DB, authorId));
    if (over !== null) {
      return refused(jsonError(409, "quota_exceeded", over));
    }
  }
  return { kind: "ok", unclaimed };
}

export async function createDerivedSketch(
  input: DeriveInput
): Promise<DeriveResult> {
  const { author, token, parent, files, digests, title, visibility } = input;

  const assets = await planAssetClaim(author.id, digests);
  if (assets.kind === "refused") return assets;

  // Gist を作ってからでは戻せないので、上限 (ADR 1283) は先に確かめる。
  const limited = await checkDailyLimit(
    env.DB,
    author.id,
    "create",
    1,
    Date.now()
  );
  if (limited !== null) return refused(limited);
  try {
    await assertCreatable(env.DB, "sketch", author.id);
  } catch (error) {
    return refused(creationLimitResponse(error));
  }

  // 作品の ID を先に決める。`LICENSE` に作品の URL (`/s/<id>`) を書くので、Gist に
  // 書く時点で要る。
  const sketchId = generateSketchId();
  // 選んだ公開範囲を最初の版から使う。限定公開なら自身の URL を書かない。中身とアセットは
  // 親のファイルをそのまま写す (#395)。派生の派生なら、親より上流の作者も書く (#709)。
  const licenseText = await licenseTextFor(
    env.DB,
    input.origin,
    { id: sketchId, visibility },
    author.login,
    files,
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
     * `files` に親の `LICENSE` とタイトルファイルは入っていない
     * (`parseGistContent` が外す)。子の分はここで足す。
     */
    const created = await createGist({
      ownerId: author.id,
      apiOrigin: githubOrigins().api,
      token,
      files: buildGistFiles(files, {
        title,
        license: licenseText,
      }),
      description: gistDescription(title),
      isPublic,
    });
    content = {
      ...created,
      files,
      truncated: [],
      truncatedBlobs: {},
      fileListIncomplete: false,
      description: gistDescription(title),
      ownerId: author.id,
      isPublic,
      license: licenseText,
      titleFiles: [titleFileName(title)],
    };
  } catch (error) {
    if (error instanceof GistError) return refused(fromGistError(error));
    throw error;
  }

  // 作品より先に計上する。途中で落ちたときに残るのが「余計な計上」(手放せる) か
  // 「保存できない作品」(直せない) かの違い。
  await claimBlobs(env.DB, author.id, assets.unclaimed, Date.now());

  const lineage = {
    sketchId: parent.id,
    revision: input.revision,
    // 子の最初の版の指紋。版がこれから動かない間は一覧に載せない (#450 / ADR 0084)。
    // 比べる相手は親の今の版ではなく、配信する子の版そのもの (下で同じ
    // `content.files` を `publishRevision` へ渡す)。
    digest: await contentFingerprint(content.files),
    requiredFeature: parent.requiredFeature,
    once: input.once === true,
  };
  let sketch: Sketch;
  try {
    sketch = await createSketchFromGist(
      env.DB,
      author.id,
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
    await discardNewGist(env.DB, githubOrigins().api, token, content.id);
    if (input.once === true) {
      // 二重に押されて、もう片方が先に作った。
      const id = await findOwnCopy(
        env.DB,
        author.id,
        parent.id,
        input.revision
      );
      if (id !== null) return { kind: "exists", id };
    }
    return refused(creationLimitResponse(error));
  }

  // 主題は派生にも引き継ぐ (Phase 5)。要らなければ作者が外せる。失敗しても
  // フォーク自体は成立しているので、ここで作品を巻き戻さない。
  await copyTags(env.DB, parent.id, sketch.id);

  const published = await publishRevision(
    sketch.id,
    content.id,
    content.revision,
    content.files,
    // ETag はこの応答には無い形で来る。次の再検証で埋まる。
    null,
    // エディタの回の外で作る最初の版。その場で区切る (#679)。
    true,
    { committedAt: content.committedAt }
  );
  return { kind: "created", sketch, content, published };
}
