/**
 * 作品のライセンス (CC BY 4.0) を Gist の `LICENSE` へ書く (#289 / ADR 0044 の決定 3・ADR 0098)。
 *
 * Gist は p5stage の外へ出ていくので、作品ページに出すだけでは Gist を読む人に伝わらない。
 * 書くのは 2 か所 — 保存 (`api/sketches/[id]/files.ts`) と派生 (`.../fork.ts`) — で、
 * 中身の組み立てはここに 1 つ置く。
 */

import type { SketchFiles } from "@p5stage/shared";

import { sketchPermalink } from "./content";
import { contentFingerprint } from "./fingerprint";
import {
  licenseAssetNames,
  licenseFileContent,
  type LicenseFileSource,
} from "./license";
import type { Visibility } from "./sketch";
import { getLicenseLineage, type LicenseLineageNode } from "./store";

/** 作品の恒久リンクの絶対 URL。改名で変わらない `/s/<id>` を使う。 */
export function sketchUrl(origin: string, sketchId: string): string {
  return new URL(sketchPermalink(sketchId), origin).href;
}

/**
 * `LICENSE` に書く作品の URL。**公開の作品だけ**。
 *
 * Gist は公開のことがある (取り込んだ公開 Gist・公開 Gist の fork・#165 より前の作品)。
 * 限定公開の作品の URL を書くと、GitHub 上で誰でも辿れてしまう。公開範囲を変えても
 * `LICENSE` は書き直さない — 公開から限定公開へ変えたなら URL は公開中にすでに出ていた
 * もので、限定公開から公開へ変えたなら次の保存で足される。
 */
export function licenseSketchUrl(
  origin: string,
  sketch: { readonly id: string; readonly visibility: Visibility }
): string | null {
  return sketch.visibility === "public" ? sketchUrl(origin, sketch.id) : null;
}

/**
 * `LICENSE` に書く派生元の事実を、系譜の 1 世代から組み立てる。`modifiedBy` は、その中身を
 * 変えた 1 つ下の世代の作者。
 */
export function licenseFileSource(
  origin: string,
  node: Omit<LicenseLineageNode, "forkedFromDigest">,
  modifiedBy: string | null
): LicenseFileSource {
  return {
    authorLogin: node.ownerLogin,
    // 限定公開の作品の URL は書かない (子の Gist を開いた全員へ配られる)。削除した作品は
    // 開けない URL になるので書かない。どちらも作者は書く (クレジットは残す)。
    url:
      node.visibility === "public" && node.deletedAt === null
        ? sketchUrl(origin, node.id)
        : null,
    modifiedBy,
  };
}

/** `LICENSE` の中身を組み立てるのに要る、作品の事実。 */
export interface LicenseSubject {
  readonly id: string;
  readonly visibility: Visibility;
}

/**
 * 作品の `LICENSE` の中身。保存と派生のどちらもここで組み立てる。
 *
 * `authorLogin` は作品の作者 (書き込みのエンドポイントでは本人のセッションの login)。
 * `files` は Gist に書く中身。含めたアセットの名前 (#395) と、派生元から変えたかを読む。
 *
 * 派生なら系譜を先祖まで引き、どの世代の作者も書く (#709)。**変更の表示は指紋で決める** —
 * ある世代が派生した時点の中身 (`forked_from_digest`) と、その世代から次が派生した時点の
 * 中身 (次の世代の `forked_from_digest`。自分なら今の `files`) が違えば、その世代が変えた。
 * 「変えた」の線は一覧の判定 (ADR 0084) と同じで、空白とコメントの違いは数えない。
 *
 * 派生の直後は作品の行がまだ無いので、派生元を `newForkOf` で渡す。中身は派生元のままで、
 * 自分の変更は無い。
 */
export async function licenseTextFor(
  db: D1Database,
  origin: string,
  sketch: LicenseSubject,
  authorLogin: string,
  files: SketchFiles,
  options: { readonly newForkOf?: string } = {}
): Promise<string> {
  const { newForkOf } = options;
  return licenseTextFrom(
    await getLicenseLineage(db, newForkOf ?? sketch.id),
    origin,
    sketch,
    authorLogin,
    files,
    options
  );
}

/**
 * 引き終えた系譜から組み立てる (`licenseTextFor`)。まとめて受け取った版 (#913) は、系譜を 1 回だけ
 * 引いて版の数だけ組み立てる。
 */
export async function licenseTextFrom(
  lineage: readonly LicenseLineageNode[],
  origin: string,
  sketch: LicenseSubject,
  authorLogin: string,
  files: SketchFiles,
  options: { readonly newForkOf?: string } = {}
): Promise<string> {
  const content = await contentFingerprint(files);
  const { newForkOf } = options;

  const upstream = newForkOf === undefined ? lineage.slice(1) : lineage;
  // 近い順の「派生させた側」。`upstream[i]` を派生させたのが `takers[i]`。先頭は今書いている
  // 作品で、行が無い (派生の直後) なら補う。
  const takers = [
    {
      ownerLogin: authorLogin,
      forkedFromDigest:
        newForkOf === undefined
          ? (lineage[0]?.forkedFromDigest ?? null)
          : content,
    },
    ...upstream,
  ];
  const sources = upstream.map((node, index) => {
    const taker = takers[index];
    // 派生させた側が受け取った中身と、その次へ渡した中身 (自分なら今の中身)。どちらかが
    // 分からなければ、変えたとは言わない。
    const taken = taker?.forkedFromDigest ?? null;
    const handed =
      index === 0 ? content : (takers[index - 1]?.forkedFromDigest ?? null);
    const changed = taken !== null && handed !== null && taken !== handed;
    return licenseFileSource(
      origin,
      node,
      changed ? (taker?.ownerLogin ?? null) : null
    );
  });

  return licenseFileContent(
    {
      authorLogin,
      url: licenseSketchUrl(origin, sketch),
      assets: licenseAssetNames(files),
    },
    sources
  );
}
