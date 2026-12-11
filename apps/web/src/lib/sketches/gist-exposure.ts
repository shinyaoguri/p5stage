/**
 * Gist の場所を誰に渡すか (#445)。
 *
 * Gist は作者が持つ記録の置き場で、閲覧者への入口ではない。p5stage が見せる範囲を
 * 作者が選べても、Gist に辿れれば全部の版が見えてしまうので、**Gist の ID と URL は
 * 作者本人にだけ返す**。作者以外に返す応答はここを通して形を決める。
 *
 * secret Gist は「URL を知っていれば誰でも見られる」もので、GitHub 側にアクセス制御は
 * 無い。ここで守れるのは「p5stage が配らない」ことまで (限定公開の注意書きと同じ水準)。
 */

import { faceOf, type Sketch } from "./sketch";

/**
 * 作者以外に返してよい作品の形。Gist の ID・一覧に載せない理由 (`listingHold` — #551)・
 * 運営の処分 (`moderationHold` — #451) を持たない。返すと「派生して何も変えていない」
 * 「通報を受けている」が外から分かる。
 */
export type SketchForViewer = Omit<
  Sketch,
  "gistId" | "listingHold" | "moderationHold"
>;

/** 作者以外への応答から落とす鍵。 */
const OWNER_ONLY_KEYS: ReadonlySet<string> = new Set([
  "gistId",
  "listingHold",
  "moderationHold",
]);

/** 応答を組む相手。未ログインなら null。 */
export interface GistViewer {
  readonly id: number;
  readonly login: string;
}

/** Gist のページの URL。 */
export function gistPageUrl(login: string, gistId: string): string {
  return `https://gist.github.com/${login}/${gistId}`;
}

/**
 * 作品を、見ている人に返してよい形にする。
 *
 * 作者本人には行をそのまま返し、Gist のページの URL も添える (凍結した作品は Gist が
 * 消えているので添えない — 辿っても 404 になるだけ)。作者以外には Gist の ID を外す。
 */
export function sketchForViewer(
  sketch: Sketch,
  viewer: GistViewer | null
): {
  readonly sketch: Sketch | SketchForViewer;
  readonly gistUrl: string | null;
} {
  if (viewer !== null && viewer.id === sketch.ownerId) {
    const gistUrl =
      sketch.gistId === null || sketch.gistDeletedAt !== null
        ? null
        : gistPageUrl(viewer.login, sketch.gistId);
    return { sketch, gistUrl };
  }
  // 作者以外には作品の顔 (最後に編集の回の区切りが付いた版 — #679 / ADR 0108) を返す。
  // 作者の最新の SHA・サムネイルを返すと、伏せている版の在りかが分かる。
  // 鍵ごと落とす (値を null にすると「Gist が無い作品」「載せてよい作品」と読み違えられる)。
  const hidden = Object.fromEntries(
    Object.entries(faceOf(sketch)).filter(([key]) => !OWNER_ONLY_KEYS.has(key))
  ) as SketchForViewer;
  return { sketch: hidden, gistUrl: null };
}
