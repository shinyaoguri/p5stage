/**
 * 作品の外向きのライセンス (#630 / ADR 0098)。
 *
 * D1 にも DOM にも触らない純ロジック。
 *
 * p5stage の作品は、すべて CC BY 4.0 で外へも許す。作者に選ばせない — CC BY と MIT のように
 * 外で許すことがほぼ同じものを並べると、作品を出す人が迷うだけで得るものが薄い (ADR 0098)。
 * サイト内の閲覧・実行・派生の許しは、これとは別に利用規約が一律に持つ (ADR 0044 の決定 1)。
 */

import { readAssetManifest, type SketchFiles } from "@p5stage/shared";

/**
 * 作品のライセンス。D1 には SPDX の識別子で持つ (`sketches.license`)。
 *
 * 型を 1 つの値に絞って残すのは、CC のライセンスが撤回できないから。方針を後で変えても、
 * それまでの作品がどのライセンスで出たかを行ごとに辿れるようにしておく。
 */
export type License = "CC-BY-4.0";

/** すべての作品に付けるライセンス。 */
export const SKETCH_LICENSE: License = "CC-BY-4.0";

/** 略称。バッジや選択肢の代わりの 1 行に出す。 */
export const LICENSE_SHORT_NAME = "CC BY 4.0";

/** 正式な名前。`LICENSE` ファイルに書く (外の読み手に通じる名前)。 */
export const LICENSE_NAME = "Creative Commons Attribution 4.0 International";

/** ライセンスの本文がある URL。全文を Gist に書かない代わりに指す。 */
export const LICENSE_URL = "https://creativecommons.org/licenses/by/4.0/";

/** 外で何をしてよいかを平易な文で (#395)。 */
export const LICENSE_PLAIN = "クレジットを残せば、外でも自由に使える";

/** `LICENSE` に書く派生元 (直接の親と、さらに上流の作品) の事実。 */
export interface LicenseFileSource {
  /** 派生元の作者 (GitHub の login)。 */
  readonly authorLogin: string;
  /**
   * 派生元の作品の URL。**公開の作品のときだけ**渡す。限定公開の親の URL を書くと、
   * 子の Gist を開いた全員へ配られる (作品ページの系譜の表示と同じ線 — ADR 0018)。
   * 削除された親も URL を持たない。
   */
  readonly url: string | null;
  /**
   * この作品の中身を変えた、1 つ下の世代の作者 (GitHub の login)。変えていない・
   * 分からなければ null。CC BY 4.0 の変更の表示 (#709)。
   */
  readonly modifiedBy: string | null;
}

/** `LICENSE` に書く作品の事実。 */
export interface LicenseFileSubject {
  /** 作者 (GitHub の login)。 */
  readonly authorLogin: string;
  /**
   * 作品の恒久リンク (`/s/<id>` — 改名で変わらない URL)。**公開の作品のときだけ**
   * 渡す。Gist は公開のこともあり (取り込んだ公開 Gist・公開 Gist の fork など —
   * #165)、限定公開の作品の URL を書くと GitHub 上で誰でも辿れてしまう。
   */
  readonly url: string | null;
  /**
   * 作品に含めたアセットのファイル名 (`assets.json` の名前 — #395)。並べて、ライセンスの
   * 対象の断りがどのファイルに当たりうるかを外の読み手にも見えるようにする。無ければ空。
   */
  readonly assets?: readonly string[];
}

/** URL を書かない派生元の、URL の代わりの断り。 */
const HIDDEN_SOURCE_URL = "(非公開または削除された作品のため URL は載せません)";

/** 派生元の中身を変えたことの表示。変えていなければ空。 */
function changesLine(source: LicenseFileSource): string[] {
  return source.modifiedBy === null
    ? []
    : [`Changes: modified by ${source.modifiedBy}`];
}

/**
 * Gist に書く `LICENSE` の中身。
 *
 * 全文ではなく、識別子・名前・作者・作品の URL・ライセンスの URL の数行にする。
 * 派生なら、元の作者と元作品の URL も書く (CC BY のクレジットを外の読み手へも残す)。
 * `sources` は近い順の派生元で、先頭が直接の親。**派生の派生では、さらに上流の作品も
 * 並べる** — 中身には上流のコードも含まれ、CC BY 4.0 は受け取った作者の表示と変更の表示を
 * 維持するよう求める (第 3 条 (a)(1)。#709)。
 *
 * **時刻を入れない。** 中身が同じなら毎回同じ文字列になり、保存のたびに `LICENSE` だけが
 * 変わったリビジョンが積み上がらない (Gist は中身の変わらないファイルを差分に出さない)。
 *
 * 作品のタイトルも書かない。タイトルは保存を挟まずに変えられるので、書くと Gist の
 * `LICENSE` が次の保存まで古いタイトルのまま残る。作品は URL で指せば足りる。
 */
export function licenseFileContent(
  subject: LicenseFileSubject,
  sources: readonly LicenseFileSource[]
): string {
  const lines = [
    `SPDX-License-Identifier: ${SKETCH_LICENSE}`,
    `License: ${LICENSE_NAME}`,
    `License URL: ${LICENSE_URL}`,
    "",
    `Copyright (c) ${subject.authorLogin}`,
    `Author: ${subject.authorLogin} (https://github.com/${subject.authorLogin})`,
    `Sketch: ${subject.url ?? "(限定公開の作品のため URL は載せません)"}`,
  ];

  const [parent, ...earlier] = sources;
  if (parent !== undefined) {
    lines.push(
      "",
      `Derived from: ${parent.url ?? HIDDEN_SOURCE_URL}`,
      `Original author: ${parent.authorLogin} (https://github.com/${parent.authorLogin})`,
      ...changesLine(parent)
    );
  }
  if (earlier.length > 0) {
    lines.push(
      "",
      "Earlier sources (works the sketch above was derived from, nearest first / さらに上流の作品。近い順):",
      ...earlier.flatMap((source) => [
        `- Author: ${source.authorLogin} (https://github.com/${source.authorLogin})`,
        `  Sketch: ${source.url ?? HIDDEN_SOURCE_URL}`,
        ...changesLine(source).map((line) => `  ${line}`),
      ])
    );
  }

  const assets = sortedAssetNames(subject.assets ?? []);
  if (assets.length > 0) {
    lines.push(
      "",
      "Assets (files included in this sketch / 作品に含めたファイル):",
      ...assets.map((name) => `- ${name}`)
    );
  }

  lines.push(
    "",
    "このライセンスの対象は、作者が権利を持つ部分に限ります。作品に含めた他人の素材やライブラリは、それぞれのライセンスに従います。",
    "This license covers only the parts the author holds rights to. Third-party assets and libraries included in this sketch remain under their own licenses.",
    ""
  );
  return lines.join("\n");
}

/**
 * `LICENSE` に並べるアセットの名前。重なりを落として名前順にする — `assets.json` の
 * 書き出し (`serializeAssetManifest`) と同じ順で、中身が同じなら毎回同じ文字列になる。
 */
function sortedAssetNames(names: readonly string[]): string[] {
  return [...new Set(names)].sort((a, b) => a.localeCompare(b));
}

/**
 * 作品のファイルから、ライセンスの断りに使うアセットの名前を読む (#395)。
 *
 * `assets.json` が無い・読めないときは空。読めないマニフェストは保存の前に止まる
 * (`checkManifest`) ので、ここで理由を言い直さない。
 */
export function licenseAssetNames(files: SketchFiles): readonly string[] {
  const manifest = readAssetManifest(files);
  if (manifest === null || !manifest.ok) return [];
  return sortedAssetNames(Object.keys(manifest.manifest.assets));
}

/**
 * ライセンスの対象の断り。ライセンスを見せる欄には必ず添える。
 *
 * 作品に含めた画像・フォント・音・他人のライブラリの権利は作者に無い。そこまで
 * CC BY 4.0 で出せると読める画面にすると、偽りの表示をさせることになる。
 */
export const LICENSE_SCOPE_NOTE =
  "ライセンスの対象は、あなたが権利を持つ部分に限ります。作品に含めた他人の素材やライブラリは、それぞれのライセンスに従います。";

/**
 * アセットを使う作品のライセンス欄に添える断り (#395)。アセットが無ければ null。
 *
 * `LICENSE_SCOPE_NOTE` の一般論だけでは、自分の作品に当てはまるのか、何をすればよいのかが
 * 分からない。p5stage は `assets.json` でアセットを把握しているので、使っている作品にだけ
 * 数と、することを具体的に言う。
 */
export function licenseAssetNote(count: number): string | null {
  if (!Number.isSafeInteger(count) || count <= 0) return null;
  return `この作品は画像などのファイルを ${count} 個使っています。他の人の素材は、説明に出典とライセンスを書いてください`;
}

/**
 * 作者自身のライセンスのファイルを持つ Gist を取り込んだときの知らせ (ADR 0098)。
 *
 * 作品は CC BY 4.0 で取り込み、次の保存で Gist の `LICENSE` を書き直す。`LICENSE.md`
 * などの別名のファイルは作品のファイルとして残り、2 つのライセンスが並んで読めてしまう
 * ので、消すよう添える。
 */
export const AUTHOR_LICENSE_FILE_NOTE =
  "この Gist には作者自身のライセンスのファイルがあります。p5stage の作品は CC BY 4.0 なので、次に保存すると LICENSE は CC BY 4.0 の表記に置き換わります。LICENSE.md など別のライセンスのファイルがあれば消してください";
