/**
 * 作品の外向きのライセンス (#289 / ADR 0044 の決定 2〜5)。
 *
 * D1 にも DOM にも触らない純ロジック。サーバ (保存・派生・ライセンスの変更) と、
 * 後から足す画面 (選択肢を出すダイアログ) が同じ判断をするよう、ここに集める。
 *
 * サイト内の閲覧・実行・派生の許しは利用規約が一律に持つ (決定 1) ので、ここで決めるのは
 * **p5stage の外へ向けた許し**だけ。派生ボタンを出すかどうかはここに左右されない。
 */

import { readAssetManifest, type SketchFiles } from "@p5stage/shared";

/**
 * 選べるライセンス (決定 2)。D1 には SPDX の識別子で持つ (`sketches.license` の CHECK と
 * 同じ並び — migrations/0027)。
 *
 * 改変禁止 (ND) と「All rights reserved」は入れない。前者は派生の機能と両立せず、
 * 後者は外へ出ていく Gist で派生の連鎖を途切れさせる。
 */
export const LICENSES = [
  "CC-BY-SA-4.0",
  "CC-BY-4.0",
  "CC-BY-NC-SA-4.0",
  "CC0-1.0",
  "MIT",
] as const;

export type License = (typeof LICENSES)[number];

/**
 * 新しく作る作品のライセンス。
 *
 * CC BY-SA にするのは、派生の連鎖を開いたまま保ちながら作者のクレジットを必ず残せるから
 * (決定 2)。新しい作品に「未指定」は選ばせない (決定 5)。
 */
export const DEFAULT_LICENSE: License = "CC-BY-SA-4.0";

export function isLicense(value: unknown): value is License {
  return typeof value === "string" && LICENSES.includes(value as License);
}

interface LicenseInfo {
  /**
   * 選ぶ画面で読む名前 (#395)。**外で何をしてよいか**を平易な文で言う。略称や
   * 「表示 — 継承」だけでは、CC を知らない人には何を選んでいるのか分からない。
   */
  readonly plain: string;
  /**
   * 識別子を人が読む形にした略称 (`CC BY-SA 4.0` など)。バッジや選択肢の頭に出す。
   * CC の利用者に通じるのはこの形で、日本語の「表示」だけでは CC のどれか分からない。
   */
  readonly shortName: string;
  /** 画面に出す短い名前 (ADR 0044 の表の「表示」)。 */
  readonly label: string;
  /** どんな作品に向いているか (ADR 0044 の表の「向いている作品」)。選ぶ画面に添える。 */
  readonly suitedFor: string;
  /** 正式な名前。`LICENSE` ファイルに書く (外の読み手に通じる名前)。 */
  readonly name: string;
  /** ライセンスの本文がある URL。全文を Gist に書かない代わりに指す (決定 3)。 */
  readonly url: string;
}

const LICENSE_INFO: Readonly<Record<License, LicenseInfo>> = {
  "CC-BY-SA-4.0": {
    plain: "クレジットを残せば自由に使える。改変したら同じ条件で",
    shortName: "CC BY-SA 4.0",
    label: "表示 — 継承",
    suitedFor: "派生を開いたまま続けたい作品",
    name: "Creative Commons Attribution-ShareAlike 4.0 International",
    url: "https://creativecommons.org/licenses/by-sa/4.0/",
  },
  "CC-BY-4.0": {
    plain: "クレジットを残せば自由に使える",
    shortName: "CC BY 4.0",
    label: "表示",
    suitedFor: "自由に使ってほしい作品",
    name: "Creative Commons Attribution 4.0 International",
    url: "https://creativecommons.org/licenses/by/4.0/",
  },
  "CC-BY-NC-SA-4.0": {
    plain: "クレジットを残せば営利目的以外で使える。改変したら同じ条件で",
    shortName: "CC BY-NC-SA 4.0",
    label: "表示 — 非営利 — 継承",
    suitedFor: "商用の再利用は断りたい作品",
    name: "Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International",
    url: "https://creativecommons.org/licenses/by-nc-sa/4.0/",
  },
  "CC0-1.0": {
    plain: "条件なしで誰でも自由に使える",
    shortName: "CC0 1.0",
    label: "権利を放棄",
    suitedFor: "素材・テンプレート",
    name: "Creative Commons Zero v1.0 Universal",
    url: "https://creativecommons.org/publicdomain/zero/1.0/",
  },
  MIT: {
    plain: "コードとして自由に使える。著作権表示は残す",
    shortName: "MIT",
    label: "MIT",
    suitedFor: "コードとして再利用してほしいもの (ライブラリ的な作品)",
    name: "MIT License",
    url: "https://opensource.org/license/mit",
  },
};

/** 略称 (`CC BY-SA 4.0` など)。 */
export function licenseShortName(license: License): string {
  return LICENSE_INFO[license].shortName;
}

/** 外で何をしてよいかを平易な文で (#395)。 */
export function licensePlain(license: License): string {
  return LICENSE_INFO[license].plain;
}

/** どんな作品に向いているか。 */
export function licenseSuitedFor(license: License): string {
  return LICENSE_INFO[license].suitedFor;
}

/** 画面に出す短い名前。 */
export function licenseLabel(license: License): string {
  return LICENSE_INFO[license].label;
}

/**
 * 選択肢に出す名前 (`クレジットを残せば自由に使える (CC BY 4.0)`)。平易な文で外で何を
 * してよいかを、括弧の略称で CC のどれかを言う (#395)。設定・作品について・派生の
 * ダイアログ・スタジオの既定と出す欄で同じ名前を使う。
 */
export function licenseOptionLabel(license: License): string {
  const { plain, shortName } = LICENSE_INFO[license];
  return `${plain} (${shortName})`;
}

/**
 * 選ぶ画面で前に出すライセンス (#395)。迷ったらこの 3 つのどれかで足りる並び。
 *
 * 非営利 (NC) は「p5stage の作品を商用に使う」場面が想像しにくく、MIT はコードとして
 * 配る作品のためのもの。どちらも選べるまま「その他」(`OTHER_LICENSES_LABEL`) に下げる。
 * 選べる値そのもの (`LICENSES` — D1 の CHECK と同じ並び) は変えない。
 */
export const PRIMARY_LICENSES: readonly License[] = [
  "CC-BY-SA-4.0",
  "CC-BY-4.0",
  "CC0-1.0",
];

/** 前に出さないライセンスをまとめる見出し (`<optgroup>` の label)。 */
export const OTHER_LICENSES_LABEL = "その他";

/** 選択肢の並び。前に出すものと、その他にまとめるもの。 */
export interface LicenseOptionGroups {
  readonly primary: readonly License[];
  readonly other: readonly License[];
}

/**
 * 選べるライセンスを、前に出すもの (`PRIMARY_LICENSES` の順) とその他 (`LICENSES` の順) に
 * 分ける (#395)。渡されなかったものは入れない — 派生の縛りで範囲が狭まっていても、同じ
 * 並びで出せる。
 */
export function licenseOptionGroups(
  licenses: readonly License[]
): LicenseOptionGroups {
  return {
    primary: PRIMARY_LICENSES.filter((license) => licenses.includes(license)),
    other: LICENSES.filter(
      (license) =>
        licenses.includes(license) && !PRIMARY_LICENSES.includes(license)
    ),
  };
}

/** 正式な名前。 */
export function licenseName(license: License): string {
  return LICENSE_INFO[license].name;
}

/** ライセンスの本文がある URL。 */
export function licenseUrl(license: License): string {
  return LICENSE_INFO[license].url;
}

/**
 * 親のライセンスから、派生 (子) が選べるライセンス (決定 4)。
 *
 * - 継承 (SA) の付く親からは、同じライセンスに固定する
 * - 表示・MIT・CC0 の親からは、どれでも選べる (クレジットは系譜から自動で出る。MIT の
 *   著作権表示は子の `LICENSE` に親の作者を書いて残す)
 * - 未指定の親からは、未指定に固定する。親の作者が外向きに何も許していない以上、
 *   子が外へ向けて許せるものは無い (親の作者が選ぶまで — `licenseOptions`)
 *
 * 自分の作品からの派生にはこれをそのまま当てない (権利者が同じなので、親との間では
 * 縛らない)。ただし系譜をさかのぼって他人の作品からの派生があれば、その縛りを引き継ぐ
 * (`licenseOptions` / `LicenseBoundary`)。
 */
export function allowedChildLicenses(
  parent: License | null
): readonly (License | null)[] {
  if (parent === null) return [null];
  if (parent === "CC-BY-SA-4.0" || parent === "CC-BY-NC-SA-4.0") {
    return [parent];
  }
  return LICENSES;
}

/**
 * 縛りの境界。作品から**持ち主が同じ親である限り**系譜をさかのぼり、最初に当たった
 * 「持ち主が違う親からの派生」(`store.ts` の `getLicenseBoundary`)。
 *
 * 自分の作品からの派生は権利者が同じなので縛らないが、それは親自身が自由に選べる
 * ときだけの話。他人の SA の作品から派生させた自分の作品を、さらに自分で派生させても、
 * 中身の権利の一部は元の作者のもので、受け取った許しの範囲は変わらない。自分の作品を
 * 1 つ挟むだけで縛りが外れると、誰でも 2 手で SA を外せる。
 */
export interface LicenseBoundary {
  /** 境界の作品 (自分自身のこともある)。 */
  readonly sketchId: string;
  /** 境界の作品が派生した時点で、親 (他人の作品) が持っていたライセンス。 */
  readonly forkedFromLicense: License | null;
  /** 境界の親の今のライセンス。親の行が無ければ null。 */
  readonly parentLicenseNow: License | null;
}

/** 変えられる先と、縛りの根拠。 */
export interface LicenseOptions {
  /** 選べるライセンス。空なら変えられない (未指定に固定されている)。 */
  readonly options: readonly License[];
  /**
   * 縛りの根拠にしたライセンス。境界が無ければ null。境界の作品が派生した時点で親が
   * 未指定で、親の作者がその後に選んでいれば、親の今の値になる (下の「解除」)。
   * 境界の作品自身のライセンスを変えるときは、これを `forked_from_license` へ書く。
   */
  readonly basis: License | null;
}

/**
 * 作品のライセンスを選べる範囲 (決定 4 / 5)。後から変えるとき・自分の作品から
 * 派生させるときの両方で使う。
 *
 * - 境界が無い (派生でない・自分の作品だけの系譜) なら、5 つのどれでも選べる
 * - 境界があれば、**境界の作品が派生した時点の親のライセンス**で縛る。親が後から
 *   変えても縛りは動かさない (受け取った許しは取り消せない — その逆に、親が SA へ
 *   締めても後から縛り直すこともしない)
 * - ただし、派生した時点で親が未指定で、**親の作者がその後に選んだ**なら、親の今の値で
 *   縛り直す。未指定の縛りは「親の作者が選ぶまで」の仮のもの (決定 4 の表) で、選んだ
 *   時点で親の作者は外へ向けた許しを出している
 *
 * 未指定は選択肢に入れない (新しく選ぶ作品に未指定を選ばせない — 決定 5)。未指定に
 * 固定されているときは選択肢が空になる。
 */
export function licenseOptions(
  boundary: Pick<
    LicenseBoundary,
    "forkedFromLicense" | "parentLicenseNow"
  > | null
): LicenseOptions {
  if (boundary === null) return { options: LICENSES, basis: null };

  const basis = boundary.forkedFromLicense ?? boundary.parentLicenseNow;
  return {
    options: allowedChildLicenses(basis).filter(isLicense),
    basis,
  };
}

/**
 * 派生の親について、ライセンスの判定に要る事実。
 *
 * - `other` 他人の作品。子は親の今のライセンスで縛る (`allowedChildLicenses`)
 * - `own` 自分の作品。親との間では縛らないが、**親自身が今変えられる範囲**
 *   (`licenseOptions(親の境界)`) を子も引き継ぐ。系譜をさかのぼった先に他人の作品からの
 *   派生があれば、その縛りが子にも掛かる (権利者が同じという前提が崩れるため)
 */
export type ForkLicenseParent =
  | { readonly kind: "other"; readonly license: License | null }
  | {
      readonly kind: "own";
      readonly license: License | null;
      /** 親自身が今変えられる範囲 (`licenseOptions(...).options`)。空なら未指定に固定。 */
      readonly options: readonly License[];
    };

/** 派生のときに選べるライセンスと、選んでいないときの値。 */
export interface ForkLicenseChoices {
  /** 選べるもの。null は「未指定のまま」(未指定の親から派生させるときだけ入る)。 */
  readonly choices: readonly (License | null)[];
  /** 選んでいないときの値 (ダイアログの初期値でもある)。 */
  readonly initial: License | null;
}

/**
 * 派生のときに選べるライセンス (#289 / ADR 0044 の決定 4)。
 *
 * サーバの判定 (`decideForkLicense`) と派生のダイアログの選択肢が同じ答えを出すよう、
 * ここ 1 か所で決める。
 *
 * - 他人の作品からの派生は `allowedChildLicenses(親)` の中から。初期値は親と同じ
 *   (未指定の親からは未指定のまま — 親の作者が選ぶまで)
 * - 自分の作品からの派生は、親自身が今変えられる範囲の中から。親が未指定に固定されて
 *   いれば子も未指定。初期値は親と同じ。親が自由に選べるのに未指定なら既定
 *   (新しい作品に未指定を選ばせない — 決定 5)
 */
export function forkLicenseChoices(
  parent: ForkLicenseParent
): ForkLicenseChoices {
  const choices: readonly (License | null)[] =
    parent.kind === "other"
      ? allowedChildLicenses(parent.license)
      : parent.options.length === 0
        ? [null]
        : parent.options;

  const fallback = choices.includes(DEFAULT_LICENSE)
    ? DEFAULT_LICENSE
    : (choices[0] ?? null);
  return {
    choices,
    initial: choices.includes(parent.license) ? parent.license : fallback,
  };
}

/** `LICENSE` に書く派生元の事実。 */
export interface LicenseFileParent {
  /** 派生元の作者 (GitHub の login)。 */
  readonly authorLogin: string;
  /**
   * 派生元の作品の URL。**公開の作品のときだけ**渡す。限定公開の親の URL を書くと、
   * 子の Gist を開いた全員へ配られる (作品ページの系譜の表示と同じ線 — ADR 0018)。
   * 削除された親も URL を持たない。
   */
  readonly url: string | null;
  /** 派生した時点で親が持っていたライセンス (`forked_from_license`)。 */
  readonly license: License | null;
}

/** `LICENSE` に書く作品の事実。 */
export interface LicenseFileSubject {
  readonly license: License;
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

/**
 * Gist に書く `LICENSE` の中身 (決定 3)。
 *
 * 全文ではなく、識別子・名前・作者・作品の URL・ライセンスの URL の数行にする。
 * 派生なら、元の作者・元作品の URL・元のライセンスも書く。
 *
 * **時刻を入れない。** 中身が同じなら毎回同じ文字列になり、保存のたびに `LICENSE` だけが
 * 変わったリビジョンが積み上がらない (Gist は中身の変わらないファイルを差分に出さない)。
 * ライセンスを変えた経緯は Gist のリビジョンそのものが持つ。
 *
 * 作品のタイトルも書かない。タイトルは保存を挟まずに変えられるので、書くと Gist の
 * `LICENSE` が次の保存まで古いタイトルのまま残る。作品は URL で指せば足りる。
 */
export function licenseFileContent(
  subject: LicenseFileSubject,
  parent: LicenseFileParent | null
): string {
  const lines = [
    `SPDX-License-Identifier: ${subject.license}`,
    `License: ${licenseName(subject.license)} (${licenseLabel(subject.license)})`,
    `License URL: ${licenseUrl(subject.license)}`,
    "",
    `Copyright (c) ${subject.authorLogin}`,
    `Author: ${subject.authorLogin} (https://github.com/${subject.authorLogin})`,
    `Sketch: ${subject.url ?? "(限定公開の作品のため URL は載せません)"}`,
  ];

  if (parent !== null) {
    lines.push(
      "",
      `Derived from: ${parent.url ?? "(非公開または削除された作品のため URL は載せません)"}`,
      `Original author: ${parent.authorLogin} (https://github.com/${parent.authorLogin})`,
      `Original license: ${
        parent.license === null
          ? "未指定 (not specified)"
          : `${parent.license} (${licenseUrl(parent.license)})`
      }`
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
