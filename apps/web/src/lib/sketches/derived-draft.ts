/**
 * 手元で書き換えた教材を、初めて保存するときに派生として作るための確かめ (#1425 / ADR 1425)。
 *
 * 「派生させる」(`POST /api/sketches/:id/fork`) は元の中身を写した作品を先に作る。こちらは
 * 中身が既に手元で変わっているので、系譜を付けた器だけを作り、中身は普通の保存で届く。
 * 断る条件は派生と同じにする。
 */

import { env } from "cloudflare:workers";

import { jsonError } from "../http/api";
import { refuseUnsupported } from "../release/required-feature";
import { planAssetClaim } from "./derive";
import { contentFingerprint } from "./fingerprint";
import { planSketchFork } from "./fork";
import { isSketchId } from "./id";
import { isRevisionSha } from "./revision-view";
import {
  isVisibility,
  SketchInputError,
  type SketchLineage,
  type Visibility,
} from "./sketch";
import { getSketch } from "./store";
import { viewableRevision } from "./viewable-revision";

/** 書き換えた元の作品。 */
export interface DerivedFrom {
  readonly sketchId: string;
  /** 書き始めたときに見ていた版。 */
  readonly revision: string;
  /** 書き始めたときに見えていた公開範囲 (#975 — 限定公開に変わったら公開で作らせない)。 */
  readonly sourceVisibility: Visibility;
}

/** 本文の `derivedFrom`。付いていなければ null (ふつうの新しい作品)。 */
export function parseDerivedFrom(body: unknown): DerivedFrom | null {
  const value =
    typeof body === "object" && body !== null && "derivedFrom" in body
      ? body.derivedFrom
      : null;
  if (value === null || value === undefined) return null;
  const source = value as Record<string, unknown>;
  const { sketchId, revision, sourceVisibility } = source;
  if (
    typeof sketchId !== "string" ||
    !isSketchId(sketchId) ||
    typeof revision !== "string" ||
    !isRevisionSha(revision) ||
    !isVisibility(sourceVisibility)
  ) {
    throw new SketchInputError("元の作品の指定が不正です");
  }
  return { sketchId, revision, sourceVisibility };
}

export type DerivedDraftPlan =
  | {
      readonly kind: "ok";
      readonly lineage: Omit<SketchLineage, "once">;
      /** 新しく計上する素材。 */
      readonly unclaimed: readonly string[];
    }
  | { readonly kind: "refused"; readonly response: Response };

export async function planDerivedDraft(
  request: Request,
  authorId: number,
  origin: DerivedFrom,
  visibility: Visibility
): Promise<DerivedDraftPlan> {
  const refused = (response: Response): DerivedDraftPlan => ({
    kind: "refused",
    response,
  });
  const notFound = () =>
    refused(jsonError(404, "not_found", "元の作品が見つかりません"));

  const parent = await getSketch(env.DB, origin.sketchId);
  if (parent === null) return notFound();
  const unsupported = refuseUnsupported(parent.requiredFeature, "sketch");
  if (unsupported !== null) return refused(unsupported);
  if (parent.gistDeletedAt !== null) {
    return refused(
      jsonError(
        409,
        "gist_deleted",
        "この作品の Gist は削除されたため、派生させられません"
      )
    );
  }
  if (
    visibility === "public" &&
    origin.sourceVisibility === "public" &&
    parent.visibility === "unlisted"
  ) {
    return refused(
      jsonError(
        409,
        "source_unlisted",
        "元の作品が限定公開に変わりました。公開範囲を選び直してください"
      )
    );
  }

  // 見ていない版を元にした派生は作れない (伏せた版の指紋を系譜に残さない)。
  const content = await viewableRevision(request, parent, origin.revision);
  if (content.kind === "unavailable") {
    return refused(
      jsonError(503, "revision_unavailable", "今は元の作品を読めません")
    );
  }
  if (content.kind === "missing") return notFound();

  const decision = planSketchFork({
    files: content.files,
    truncated: [],
    fileListIncomplete: false,
  });
  if (decision.kind === "reject") {
    return refused(jsonError(422, decision.reason, decision.message));
  }
  const assets = await planAssetClaim(authorId, decision.digests);
  if (assets.kind === "refused") return assets;

  return {
    kind: "ok",
    lineage: {
      sketchId: parent.id,
      revision: content.revision,
      // 元の中身の指紋。何も変えずに保存した間は、一覧に載せない (ADR 0084)。
      digest: await contentFingerprint(content.files),
      requiredFeature: parent.requiredFeature,
    },
    unclaimed: assets.unclaimed,
  };
}
