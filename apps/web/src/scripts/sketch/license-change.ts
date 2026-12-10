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
  licensePlain,
  licenseShortName,
  licenseSuitedFor,
  type License,
} from "../../lib/sketches/license";
import { readFailureResponse, retryAfterTerms } from "../legal/terms-required";

/** 作品の今のライセンスと、後から変えられる先。 */
export interface LicenseState {
  /** 今のライセンス。null は未指定 (この仕組みより前の作品・未指定の親からの派生など)。 */
  readonly license: License | null;
  /** 変えられる先。空なら未指定に固定されている (元の作者が選ぶまで)。 */
  readonly options: readonly License[];
  /**
   * 未指定で、Gist に作者自身のライセンスのファイルがあるか (#289)。あれば、選ぶと
   * そのファイルが p5stage の `LICENSE` に置き換わることを選ぶ画面で言う。
   */
  readonly authorLicenseFile?: boolean;
}

/** 作者自身のライセンスのファイルがある作品の、ライセンス欄の断り。 */
export const AUTHOR_LICENSE_FILE_NOTE =
  "Gist にある作者自身のライセンスのファイルは、ここで選ぶと p5stage の LICENSE に置き換わります";

/**
 * ライセンスの対象の断り (決定 2)。選ぶ画面には必ず添える。
 *
 * 作品に含めた画像・フォント・音・他人のライブラリの権利は作者に無い。そこまで
 * 選んだライセンスで出せると読める画面にすると、偽りの表示をさせることになる。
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

/** 未指定の作品を開いたときの促し (決定 5)。押すと作品の情報が開く。 */
export const LICENSE_PROMPT =
  "この作品のライセンスはまだ選ばれていません。p5stage の外での再利用の条件を選べます";

/** 促しに添える操作の名前。 */
export const LICENSE_PROMPT_ACTION = "ライセンスを選ぶ";

/** 未指定の親から派生させるときの、選択肢の名前。 */
export const UNSPECIFIED_CHOICE_LABEL = "未指定のまま (元の作者が選ぶまで)";

/**
 * 選んでいるライセンスの説明。略称・外で何をしてよいか・向いている作品 (ADR 0044 の表)。
 *
 * 平易な文 (`licensePlain`) を選択肢の名前と重ねて言うのは、狭い欄 (作品についての
 * ドロワー) では閉じた select の文字が途中で切れ、どれを選んでいるのかが読めないため (#395)。
 */
export function licenseHint(license: License): string {
  return `${licenseShortName(license)}: ${licensePlain(license)}。${licenseSuitedFor(license)}に向いています`;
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
 * - 変えられる先が無い — 未指定の作品からの派生で、その作者が選ぶまで未指定に固定
 * - 変えられる先が今の値 1 つだけ — 継承 (SA) の作品からの派生で固定
 *
 * 変えられる先が 1 つでも今の値と違う (未指定の親の作者が後から選び、縛り直された)
 * なら固定ではない。その 1 つを選べる。
 *
 * 縛りの元は**直接の親とは限らない** (自分の作品を挟んでも、系譜の上の他人の作品の
 * 縛りを引き継ぐ — `LicenseBoundary`)。どこが元かはここでは分からないので、「元の作品」
 * とは言わず、系譜の上の他人の作品と言う。
 */
export function licenseLockReason(state: LicenseState): string | null {
  if (state.options.length === 0) {
    return "系譜の元にある他人の作品のライセンスが未指定のため、その作者が選ぶまで未指定のままです";
  }
  const [only] = state.options;
  if (
    state.options.length === 1 &&
    only !== undefined &&
    only === state.license
  ) {
    const name = licenseShortName(only);
    return `系譜の元にある他人の作品のライセンス (${name}) により、ライセンスは ${name} に固定です`;
  }
  return null;
}

/**
 * 開いたときに、ライセンスを選ぶよう促すか (決定 5)。
 *
 * 未指定で、凍結しておらず (もう Gist に書けない)、選べる先がある作品だけ。未指定に
 * 固定された作品 (未指定の親からの派生) に促しても、選べるものが無い。Gist に作者
 * 自身のライセンスがある作品にも促さない — 上書きしないために未指定で取り込んだので、
 * 開くたびに選べと言うのは筋が違う (選ぶ道は作品の情報に残る)。
 */
export function shouldPromptLicense(input: {
  readonly license: License | null;
  readonly options: readonly License[];
  readonly frozen: boolean;
  readonly authorLicenseFile: boolean;
}): boolean {
  return (
    input.license === null &&
    !input.frozen &&
    !input.authorLicenseFile &&
    input.options.length > 0
  );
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
 *   エンドポイントから引く)。引けなかった (null) ときは 5 つを並べ、範囲の外ならサーバが 422 で断る。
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
  return { choices, initial, lockReason: forkLockReason(choices, input.own) };
}

/**
 * 派生のダイアログで選べない理由 (選べるものが 1 つしか無い)。選べるなら null。
 *
 * 他人の作品からなら縛りの元はその作品そのもの。自分の作品からなら、縛りの元は
 * 系譜の上の他人の作品 (自分の作品は自分を縛らない) なので、そう言う。
 */
export function forkLockReason(
  choices: readonly (License | null)[],
  own: boolean
): string | null {
  const [only] = choices;
  if (choices.length !== 1 || only === undefined) return null;
  if (only === null) {
    return own
      ? "系譜の元にある他人の作品のライセンスが未指定のため、派生も未指定のままです (その作者が選ぶまで)"
      : "元の作品のライセンスが未指定なので、派生も未指定のままです (元の作品の作者が選ぶまで)";
  }
  const name = licenseShortName(only);
  return own
    ? `系譜の元にある他人の作品のライセンス (${name}) により、派生も ${name} に固定です`
    : `元の作品が ${name} なので、派生も ${name} になります`;
}

/** 派生を範囲の外として断られたときに、サーバが添える今の範囲。 */
export interface ForkLicenseRefusal {
  /** 元の作品の今のライセンス。 */
  readonly parentLicense: License | null;
  readonly choices: readonly (License | null)[];
  readonly initial: License | null;
}

/**
 * 422 `license_not_allowed` の本文から、今選べる範囲を読む。読めなければ null。
 *
 * 派生のダイアログは作品ページ (共有キャッシュに載る) の古い値で選択肢を組んでいる
 * ことがある。断られたらこれで組み直す (選び直す先が無い行き止まりにしない)。
 */
export function readForkLicenseRefusal(
  body: unknown
): ForkLicenseRefusal | null {
  if (typeof body !== "object" || body === null) return null;
  const source = body as {
    parentLicense?: unknown;
    choices?: unknown;
    initial?: unknown;
  };
  if (!Array.isArray(source.choices)) return null;
  const raw: readonly unknown[] = source.choices;
  // 並びは決まった順に揃え、未指定 (null) は最後に置く。知らない値は落とす。
  const choices: (License | null)[] = LICENSES.filter((license) =>
    raw.includes(license)
  );
  if (raw.includes(null)) choices.push(null);
  if (choices.length === 0) return null;

  const initial =
    source.initial === null || isLicense(source.initial)
      ? source.initial
      : undefined;
  return {
    parentLicense: isLicense(source.parentLicense)
      ? source.parentLicense
      : null,
    choices,
    initial:
      initial !== undefined && choices.includes(initial)
        ? initial
        : (choices[0] ?? null),
  };
}

/** ライセンスを変えた結果。 */
export type LicenseSaveResult =
  | {
      readonly ok: true;
      readonly license: License;
      /** 応答の変えられる先。読めなければ null。 */
      readonly options: readonly License[] | null;
      /**
       * 書いた後の Gist の版。Gist がまだ無い・読めなければ null。
       *
       * `LICENSE` を書くと Gist の版が進む。エディタは下書きの「どの版の上に書いたか」を
       * これへ進める (#168) — 進めないと、次に開いたとき作者のコードは何も変わって
       * いないのに「古い版から書いた下書き」と読まれる。
       */
      readonly revision: string | null;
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
    revision?: unknown;
  } | null;
  // 応答が読めなくても変更は通っている。送った値を持ち、選べる先は分からない (null —
  // 呼び出し側が今までの範囲を使い続ける。次に開き直せば正しい範囲が来る)。
  return {
    ok: true,
    license: isLicense(body?.license) ? body.license : license,
    options: readLicenseOptions(body?.options),
    revision:
      typeof body?.revision === "string" && body.revision !== ""
        ? body.revision
        : null,
  };
}

/**
 * ライセンスを送り、利用規約への同意が要ると断られたら同意を尋ねて一度だけやり直す (#290)。
 *
 * LICENSE を Gist へ書くエンドポイントなので、同意の要る書き込みに当たる。`confirm` は同意を尋ねて
 * 記録まで済ませ、同意してもらえたかを返す (エディタでは `confirmTerms`)。
 */
export function saveLicenseAfterTerms(
  sketchId: string,
  license: License,
  confirm: (version: string) => Promise<boolean>
): Promise<LicenseSaveResult> {
  return retryAfterTerms(
    () => saveLicense(sketchId, license),
    (outcome) => (outcome.ok ? null : outcome.termsVersion),
    confirm
  );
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
