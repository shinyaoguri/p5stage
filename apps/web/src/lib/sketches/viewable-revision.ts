/**
 * 見ている人に出してよい版の中身を引く。
 *
 * 版の API (`/api/sketches/:id/revisions/:rev`) と、読みながら書き換えた教材を派生として
 * 保存する経路 (`POST /api/sketches` の `derivedFrom` — #1425) が使う。書き換えた人が
 * 見ていない版を元にした派生を作れないよう、判断を 1 か所に置く。
 */

import { env } from "cloudflare:workers";
import type { SketchFiles } from "@p5stage/shared";

import { liveSeenBy } from "../live/release";
import { viewerIdOf } from "../session/context";
import { resolveRevisionContent, type RevisionContent } from "./delivery";
import { viewerSeesLatest } from "./edit-visibility";
import { readHiddenSessions } from "./hidden-sessions";
import { historySubject } from "./older-revisions";
import { listableGistId } from "./revision-view";
import { isSealedAt, type Sketch } from "./sketch";

export type ViewableRevision =
  | {
      readonly kind: "ready";
      readonly revision: string;
      readonly files: SketchFiles;
      /** 誰にでも見せてよい版か (区切り済みで、引っ込めていない)。違えば共有キャッシュに載せない。 */
      readonly sealed: boolean;
    }
  /** Gist から取る版が今は取れない。 */
  | { readonly kind: "unavailable" }
  /** 無い・見せられない。区別しない (存在を漏らさない)。 */
  | { readonly kind: "missing" };

export async function viewableRevision(
  request: Request,
  sketch: Sketch,
  revision: string
): Promise<ViewableRevision> {
  // 履歴を持てない状態 (Gist が付いていない) では過去の版も出さない。凍結した作品
  // (tombstone) の過去の版は出す (ADR 0026)。
  // 判断は作品ページと同じ 1 か所に寄せてある (ADR 0016)。
  const gistId = listableGistId(sketch);
  if (gistId === null) return { kind: "missing" };

  // 引っ込めた回の版 (#1499) は作者本人にだけ返す。
  const hidden = await readHiddenSessions(env.DB, sketch);
  const own = hidden !== null && (await viewerIdOf(request)) === sketch.ownerId;
  const withheld = own ? null : hidden;

  const content: RevisionContent = await resolveRevisionContent(
    gistId,
    revision,
    undefined,
    // 台帳に無い (N より古い) 版は作者の Gist から取る (#701 / ADR 0109 決定 3)。
    historySubject(sketch, withheld),
    sketch,
    withheld
  );
  if (content.kind === "unavailable") return { kind: "unavailable" };
  // 台帳にあるのにコピーが読めない (`gone`) も「無い」に倒す。呼び出し側の次の一手は
  // 同じ — その版は出せない。
  if (content.kind !== "ready") return { kind: "missing" };

  // 編集の回の途中の版 (#679 / ADR 0108) は、作者本人とライブ中の閲覧者にだけ返す。
  // セッションを引くのは伏せた版のときだけ (区切り済みの版の要求は D1 の作品 1 行で済む)。
  // Gist から取った版は作品の顔より古い位置にあるものだけなので、区切り済み。
  const sealed =
    content.source === "gist" || isSealedAt(sketch, content.createdAt);
  if (
    !sealed &&
    !(await viewerSeesLatest(
      env.DB,
      await liveSeenBy(request, sketch),
      await viewerIdOf(request)
    ))
  ) {
    return { kind: "missing" };
  }
  return {
    kind: "ready",
    revision: content.revision,
    files: content.files,
    // 引っ込めた回のある作品を作者が読んだときは、伏せた版かもしれない。
    sealed: sealed && !own,
  };
}
