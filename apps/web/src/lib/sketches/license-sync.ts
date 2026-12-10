/**
 * 作品のライセンスを Gist の `LICENSE` へ写す (#289 / ADR 0044 の決定 3)。
 *
 * 正本は D1 の `sketches.license` で、`LICENSE` はそのコピー。Gist は p5stage の外へ
 * 出ていくので、D1 にだけ持っても読む人に伝わらない。書くのは 3 か所 — 保存
 * (`api/sketches/[id]/files.ts`)・ライセンスの変更 (`.../license.ts`)・派生
 * (`.../fork.ts`) — で、中身の組み立てはここに 1 つ置く。
 */

import { LICENSE_FILE } from "@p5stage/shared";

import { updateGist, type GistRevision } from "../github/gist";

import { sketchPermalink } from "./content";
import { gistDescription } from "./gist-payload";
import {
  licenseFileContent,
  licenseOptions,
  type License,
  type LicenseFileParent,
} from "./license";
import type { Sketch, Visibility } from "./sketch";
import { getLicenseBoundary, getLicenseParent } from "./store";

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
  },
  /** 派生した時点で親が持っていたライセンス (`forked_from_license`)。 */
  license: License | null
): LicenseFileParent {
  return {
    authorLogin: parent.ownerLogin,
    // 限定公開の親の URL は書かない (子の Gist を開いた全員へ配られる)。削除した親は
    // 開けない URL になるので書かない。どちらも元の作者は書く (クレジットは残す)。
    url:
      parent.visibility === "public" && parent.deletedAt === null
        ? sketchUrl(origin, parent.id)
        : null,
    license,
  };
}

/** `LICENSE` の中身を組み立てるのに要る、作品の事実。 */
export interface LicenseSubject {
  readonly id: string;
  readonly visibility: Visibility;
  readonly license: License | null;
  readonly forkedFromSketchId: string | null;
  readonly forkedFromLicense: License | null;
}

/**
 * 作品の `LICENSE` の中身。ライセンスが未指定なら null (書かず、消しもしない)。
 *
 * `authorLogin` は作品の作者 (書き込みのエンドポイントでは本人のセッションの login)。
 * `assets` は作品に含めたアセットの名前 (`licenseAssetNames` — #395)。
 */
export async function licenseTextFor(
  db: D1Database,
  origin: string,
  sketch: LicenseSubject,
  authorLogin: string,
  assets: readonly string[]
): Promise<string | null> {
  const license = sketch.license;
  if (license === null) return null;
  return composeLicenseText(
    db,
    origin,
    { ...sketch, license },
    authorLogin,
    assets
  );
}

/**
 * ライセンスの決まった作品の `LICENSE` の中身。
 *
 * 派生なら直接の親を引いて元の作者・元作品の URL・元のライセンスを書く。親は削除されて
 * いても引く (`getLicenseParent`)。親の行そのものが無い (系譜だけが残った) ときは、
 * 派生元を書かずに作品の分だけを書く。
 */
export async function composeLicenseText(
  db: D1Database,
  origin: string,
  sketch: LicenseSubject & { readonly license: License },
  authorLogin: string,
  assets: readonly string[]
): Promise<string> {
  const parent =
    sketch.forkedFromSketchId === null
      ? null
      : await getLicenseParent(db, sketch.forkedFromSketchId);

  return licenseFileContent(
    {
      license: sketch.license,
      authorLogin,
      url: licenseSketchUrl(origin, sketch),
      assets,
    },
    parent === null
      ? null
      : licenseFileParent(origin, parent, sketch.forkedFromLicense)
  );
}

export interface WriteGistLicenseOptions {
  /** GitHub API の宛先 (`origins.ts`)。 */
  readonly apiOrigin: string;
  readonly token: string;
  readonly gistId: string;
  /** `LICENSE` の中身 (`licenseTextFor` / `licenseFileContent`)。 */
  readonly content: string;
  /** 作品のタイトル。description を保存と同じ形に揃える。 */
  readonly title: string;
}

/**
 * Gist の `LICENSE` だけを書き換える。
 *
 * 送るのは `LICENSE` と description だけ。Gist の PATCH は**送らなかったファイルを
 * そのまま残す**ので、作者のコードには触れない (保存のエンドポイントと違って、今の
 * 中身を読んで差分を作る要が無い)。
 */
export async function writeGistLicense(
  options: WriteGistLicenseOptions
): Promise<GistRevision> {
  return updateGist({
    apiOrigin: options.apiOrigin,
    token: options.token,
    gistId: options.gistId,
    files: { [LICENSE_FILE]: { content: options.content } },
    description: gistDescription(options.title),
  });
}

/** 持ち主にだけ見せる、ライセンスを後から変えられる範囲 (#289)。 */
export interface OwnerLicenseView {
  readonly licenseOptions: readonly License[];
}

/**
 * 作品に、ライセンスを後から変えられる範囲を添える (#289 / ADR 0044 の決定 4)。
 *
 * エディタの「作品の情報」が選択肢に出す。範囲は系譜をさかのぼって決まり
 * (`getLicenseBoundary`)、クライアントでは求められない。作品を開く応答
 * (`GET .../files`) と取り込みの応答 (`POST /api/sketches/adopt` — 既に取り込んだ
 * 派生の作品が返ることがある) に載せる。どちらも持ち主にしか答えないエンドポイント
 * なので、人ごとの値を載せても混ざらない。
 */
export async function withLicenseOptions<S extends Sketch>(
  db: D1Database,
  sketch: S
): Promise<S & OwnerLicenseView> {
  const boundary = await getLicenseBoundary(db, sketch.id);
  return { ...sketch, licenseOptions: licenseOptions(boundary).options };
}
