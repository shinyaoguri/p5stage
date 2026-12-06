/**
 * 作品のライセンスを Gist の `LICENSE` へ写す (#289 / ADR 0044 の決定 3)。
 *
 * 正本は D1 の `sketches.license` で、`LICENSE` はその写し。Gist は p5stage の外へ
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
  type License,
  type LicenseFileParent,
} from "./license";
import type { Visibility } from "./sketch";
import { getLicenseParent } from "./store";

/** 作品の恒久リンクの絶対 URL。改名で変わらない `/s/<id>` を使う。 */
export function sketchUrl(origin: string, sketchId: string): string {
  return new URL(sketchPermalink(sketchId), origin).href;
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
  readonly license: License | null;
  readonly forkedFromSketchId: string | null;
  readonly forkedFromLicense: License | null;
}

/**
 * 作品の `LICENSE` の中身。ライセンスが未指定なら null (書かず、消しもしない)。
 *
 * 派生なら親を引いて元の作者・元作品の URL・元のライセンスを書く。親は削除されていても
 * 引く (`getLicenseParent`)。親の行そのものが無い (系譜だけが残った) ときは、派生元を
 * 書かずに作品の分だけを書く。
 *
 * `authorLogin` は作品の作者 (書き込みの口では本人のセッションの login)。
 */
export async function licenseTextFor(
  db: D1Database,
  origin: string,
  sketch: LicenseSubject,
  authorLogin: string
): Promise<string | null> {
  if (sketch.license === null) return null;

  const parent =
    sketch.forkedFromSketchId === null
      ? null
      : await getLicenseParent(db, sketch.forkedFromSketchId);

  return licenseFileContent(
    {
      license: sketch.license,
      authorLogin,
      url: sketchUrl(origin, sketch.id),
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
 * そのまま残す**ので、作者のコードには触れない (保存の口と違って、今の中身を読んで
 * 差分を作る要が無い)。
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
