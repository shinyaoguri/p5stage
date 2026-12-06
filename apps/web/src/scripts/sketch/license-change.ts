/**
 * 作品のライセンスを選ぶ・変える画面の側 (#289 / ADR 0044 の決定 2〜5)。
 *
 * 何を選べるかの判断そのものはサーバと同じ純ロジック (`lib/sketches/license.ts`) が
 * 持つ。ここが持つのは、**応答の読み方・選べない理由の言い方・送り方**だけ
 * (`visibility-change.ts` と同じ切り方)。DOM には触らない。
 *
 * 範囲 (後から変えられる先) は系譜をさかのぼって決まるので、クライアントでは求めない。
 * エディタは作品を開いたときの応答 (`licenseOptions`) から、作品ページの派生の
 * ダイアログは持ち主のときだけ `GET /api/sketches/:id/license` から受け取る。
 */

import {
  forkLicenseChoices,
  isLicense,
  LICENSES,
  licenseShortName,
  licenseSuitedFor,
  type License,
} from "../../lib/sketches/license";
import { readFailureResponse } from "../legal/terms-required";

/** 作品の今のライセンスと、後から変えられる先。 */
export interface LicenseState {
  /** 今のライセンス。null は未指定 (この仕組みより前の作品・未指定の親からの派生など)。 */
  readonly license: License | null;
  /** 変えられる先。空なら未指定に固定されている (元の作者が選ぶまで)。 */
  readonly options: readonly License[];
}

/**
 * ライセンスの対象の断り (決定 2)。選ぶ画面には必ず添える。
 *
 * 作品に含めた画像・フォント・音・他人のライブラリの権利は作者に無い。そこまで
 * 選んだライセンスで出せると読める画面にすると、偽りの表示をさせることになる。
 */
export const LICENSE_SCOPE_NOTE =
  "ライセンスの対象は、あなたが権利を持つ部分に限ります。作品に含めた他人の素材やライブラリは、それぞれのライセンスに従います。";

/** 未指定の作品を開いたときの促し (決定 5)。押すと作品の情報が開く。 */
export const LICENSE_PROMPT =
  "この作品のライセンスはまだ選ばれていません。p5stage の外での再利用の条件を選べます";

/** 促しに添える操作の名前。 */
export const LICENSE_PROMPT_ACTION = "ライセンスを選ぶ";

/** 未指定の親から派生させるときの、選択肢の名前。 */
export const UNSPECIFIED_CHOICE_LABEL = "未指定のまま (元の作者が選ぶまで)";

/** 選んでいるライセンスの説明 (ADR 0044 の表の「向いている作品」)。 */
export function licenseHint(license: License): string {
  return `${licenseShortName(license)} — ${licenseSuitedFor(license)}に向いています`;
}

/**
 * 応答の `sketch` からライセンスを読む。未指定・形が違えば null。
 *
 * 応答の形を信じ切らない (`readPublicity` と同じ扱い)。知らない識別子は未指定として
 * 読む — 選べる値として画面に出さない。
 */
export function readLicense(sketch: unknown): License | null {
  if (typeof sketch !== "object" || sketch === null) return null;
  const value = (sketch as { license?: unknown }).license;
  return isLicense(value) ? value : null;
}

/**
 * 変えられる先の並びを読む。配列でなければ null (読めなかった)。
 *
 * 知らない識別子は落とす。重なりも落とす (select に同じ値が 2 つ並ばないように)。
 */
export function readLicenseOptions(value: unknown): readonly License[] | null {
  if (!Array.isArray(value)) return null;
  return LICENSES.filter((license) => value.includes(license));
}

/**
 * 作品の情報でライセンスを選べない理由。選べるなら null。
 *
 * - 変えられる先が無い — 未指定の親からの派生で、元の作者が選ぶまで未指定に固定
 * - 変えられる先が今の値 1 つだけ — 継承 (SA) の作品からの派生で固定
 *
 * 変えられる先が 1 つでも今の値と違う (未指定の親の作者が後から選び、縛り直された)
 * なら固定ではない。その 1 つを選べる。
 */
export function licenseLockReason(state: LicenseState): string | null {
  if (state.options.length === 0) {
    return "元の作品のライセンスが未指定なので、元の作品の作者がライセンスを選ぶまで未指定のままです";
  }
  const [only] = state.options;
  if (
    state.options.length === 1 &&
    only !== undefined &&
    only === state.license
  ) {
    const name = licenseShortName(only);
    return `${name} の作品からの派生なので、ライセンスは ${name} に固定です`;
  }
  return null;
}

/**
 * 開いたときに、ライセンスを選ぶよう促すか (決定 5)。
 *
 * 未指定で、凍結しておらず (もう Gist に書けない)、選べる先がある作品だけ。未指定に
 * 固定された作品 (未指定の親からの派生) に促しても、選べるものが無い。
 */
export function shouldPromptLicense(input: {
  readonly license: License | null;
  readonly options: readonly License[];
  readonly frozen: boolean;
}): boolean {
  return input.license === null && !input.frozen && input.options.length > 0;
}

/** 派生のダイアログに出す選択肢。 */
export interface ForkDialogChoices {
  /** 並べる値。null は「未指定のまま」。 */
  readonly choices: readonly (License | null)[];
  /** 最初に選んでおく値。 */
  readonly initial: License | null;
  /** 1 つしか無いときの理由。選べるなら null。 */
  readonly lockReason: string | null;
}

/**
 * 派生のダイアログの選択肢 (決定 4)。
 *
 * - 他人の作品からなら、親のライセンスだけで決まる (`allowedChildLicenses`)
 * - 自分の作品からなら、親自身が今変えられる範囲 (`ownOptions` — 持ち主にだけ答える
 *   口から引く)。引けなかった (null) ときは 5 つを並べ、範囲の外ならサーバが 422 で断る。
 *   どれを選べるか分からないまま固定して見せるより、選ばせて断る方が誤りが残らない
 *
 * 判定の本体はサーバと同じ `forkLicenseChoices`。ここで足すのは理由の言い方だけ。
 */
export function forkDialogChoices(input: {
  readonly own: boolean;
  readonly parentLicense: License | null;
  readonly ownOptions: readonly License[] | null;
}): ForkDialogChoices {
  const { choices, initial } = forkLicenseChoices(
    input.own
      ? {
          kind: "own",
          license: input.parentLicense,
          options: input.ownOptions ?? LICENSES,
        }
      : { kind: "other", license: input.parentLicense }
  );

  let lockReason: string | null = null;
  const [only] = choices;
  if (choices.length === 1 && only !== undefined) {
    lockReason =
      only === null
        ? "元の作品のライセンスが未指定なので、派生も未指定のままです (元の作品の作者が選ぶまで)"
        : `元の作品が ${licenseShortName(only)} なので、派生も ${licenseShortName(only)} になります`;
  }
  return { choices, initial, lockReason };
}

/** ライセンスを変えた結果。 */
export type LicenseSaveResult =
  | {
      readonly ok: true;
      readonly license: License;
      /** 応答の変えられる先。読めなければ null。 */
      readonly options: readonly License[] | null;
    }
  | {
      readonly ok: false;
      readonly message: string;
      /** 利用規約への同意が要ると断られたときの版 (#290)。それ以外は null。 */
      readonly termsVersion: string | null;
    };

/**
 * ライセンスを送る (`PUT /api/sketches/:id/license`)。投げない。
 *
 * 成功したら、応答の変えられる先も返す。変えた後で範囲が変わることがある (未指定の
 * 親の作者が選んだ後に、子が初めて選んだ — 縛りの根拠がそこで書き込まれる)。
 */
export async function saveLicense(
  sketchId: string,
  license: License
): Promise<LicenseSaveResult> {
  let response: Response;
  try {
    response = await fetch(
      `/api/sketches/${encodeURIComponent(sketchId)}/license`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ license }),
      }
    );
  } catch {
    return {
      ok: false,
      message: "ライセンスを変えられませんでした。接続を確認してください",
      termsVersion: null,
    };
  }

  if (!response.ok) {
    const failure = await readFailureResponse(response);
    return {
      ok: false,
      message:
        failure.message ??
        (response.status === 401
          ? "ログインが切れました。ログインし直してください"
          : `ライセンスを変えられませんでした (${response.status})`),
      termsVersion: failure.termsVersion,
    };
  }

  const body = (await response.json().catch(() => null)) as {
    license?: unknown;
    options?: unknown;
  } | null;
  // 応答が読めなくても変更は通っている。送った値を持ち、選べる先は分からない (null —
  // 呼び出し側が今までの範囲を使い続ける。次に開き直せば正しい範囲が来る)。
  return {
    ok: true,
    license: isLicense(body?.license) ? body.license : license,
    options: readLicenseOptions(body?.options),
  };
}

/**
 * 自分の作品の今のライセンスと変えられる先を引く (`GET /api/sketches/:id/license`)。
 * 引けなければ null (持ち主でない・通信の失敗)。投げない。
 */
export async function loadLicenseState(
  sketchId: string
): Promise<LicenseState | null> {
  try {
    const response = await fetch(
      `/api/sketches/${encodeURIComponent(sketchId)}/license`,
      { headers: { Accept: "application/json" } }
    );
    if (!response.ok) return null;
    const body = (await response.json()) as {
      license?: unknown;
      options?: unknown;
    };
    const options = readLicenseOptions(body.options);
    if (options === null) return null;
    return { license: readLicense(body), options };
  } catch {
    return null;
  }
}
