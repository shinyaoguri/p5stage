/**
 * 作品のライセンス (CC BY 4.0) を Gist の `LICENSE` へ書く (#289 / ADR 0044 の決定 3・ADR 0098)。
 *
 * Gist は p5stage の外へ出ていくので、作品ページに出すだけでは Gist を読む人に伝わらない。
 * 書くのは 2 か所 — 保存 (`api/sketches/[id]/files.ts`) と派生 (`.../fork.ts`) — で、
 * 中身の組み立てはここに 1 つ置く。
 */

import { sketchPermalink } from "./content";
import { licenseFileContent, type LicenseFileParent } from "./license";
import type { Visibility } from "./sketch";
import { getLicenseParent } from "./store";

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

/** `LICENSE` に書く派生元の事実を、親の作品から組み立てる。 */
export function licenseFileParent(
  origin: string,
  parent: {
    readonly id: string;
    readonly ownerLogin: string;
    readonly visibility: Visibility;
    readonly deletedAt: number | null;
  }
): LicenseFileParent {
  return {
    authorLogin: parent.ownerLogin,
    // 限定公開の親の URL は書かない (子の Gist を開いた全員へ配られる)。削除した親は
    // 開けない URL になるので書かない。どちらも元の作者は書く (クレジットは残す)。
    url:
      parent.visibility === "public" && parent.deletedAt === null
        ? sketchUrl(origin, parent.id)
        : null,
  };
}

/** `LICENSE` の中身を組み立てるのに要る、作品の事実。 */
export interface LicenseSubject {
  readonly id: string;
  readonly visibility: Visibility;
  readonly forkedFromSketchId: string | null;
}

/**
 * 作品の `LICENSE` の中身。
 *
 * `authorLogin` は作品の作者 (書き込みのエンドポイントでは本人のセッションの login)。
 * `assets` は作品に含めたアセットの名前 (`licenseAssetNames` — #395)。
 *
 * 派生なら直接の親を引いて元の作者・元作品の URL を書く。親は削除されていても引く
 * (`getLicenseParent`)。親の行そのものが無い (系譜だけが残った) ときは、派生元を書かずに
 * 作品の分だけを書く。
 */
export async function licenseTextFor(
  db: D1Database,
  origin: string,
  sketch: LicenseSubject,
  authorLogin: string,
  assets: readonly string[]
): Promise<string> {
  const parent =
    sketch.forkedFromSketchId === null
      ? null
      : await getLicenseParent(db, sketch.forkedFromSketchId);

  return licenseFileContent(
    { authorLogin, url: licenseSketchUrl(origin, sketch), assets },
    parent === null ? null : licenseFileParent(origin, parent)
  );
}
