/**
 * 作品をフォークする操作のクライアント側 (Phase 4-3)。
 *
 * GitHub を叩くのはサーバ (ADR 0010)。ここが相手にするのは自分のオリジンの API だけで、
 * 持つのは**失敗をその人の次の一手に変えること** (`gist-adopt.ts` と同じ役)。
 */

import type { License } from "../../lib/sketches/license";
import { readApiFailure } from "../legal/terms-required";
import {
  readForkLicenseRefusal,
  type ForkLicenseRefusal,
} from "./license-change";

/** 範囲の外のライセンスで断られたときの、選び直しを促す文言 (#289)。 */
export const LICENSE_CHANGED_MESSAGE =
  "元の作品のライセンスが変わりました。選び直してください";

/** フォークできなかった理由。利用者に見せる文言にする。 */
export class ForkError extends Error {
  /** API のエラーの種類。通信の失敗など、応答が無いときは null。 */
  readonly code: string | null;
  /**
   * 利用規約への同意が要ると断られたときの、同意を求めている版 (#290)。
   * 同意してもらえれば、同じフォークをやり直せる。
   */
  readonly termsVersion: string | null;
  /**
   * 選んだライセンスが範囲の外として断られたときの、今選べる範囲 (#289)。
   * ダイアログはこれで選択肢を組み直す。それ以外の失敗では null。
   */
  readonly licenseRefusal: ForkLicenseRefusal | null;

  constructor(
    message: string,
    detail: {
      readonly code?: string | null;
      readonly termsVersion?: string | null;
      readonly licenseRefusal?: ForkLicenseRefusal | null;
    } = {}
  ) {
    super(message);
    this.name = "ForkError";
    this.code = detail.code ?? null;
    this.termsVersion = detail.termsVersion ?? null;
    this.licenseRefusal = detail.licenseRefusal ?? null;
  }
}

interface ForkResponse {
  readonly sketch?: { readonly id?: string };
}

/** 失敗の応答を、その人が次に何をすればいいか分かる理由にする。 */
async function describeFailure(response: Response): Promise<ForkError> {
  const body: unknown = await response.json().catch(() => null);
  const failure = readApiFailure(body);

  // 作品ページは共有キャッシュに載るので、ダイアログが組んだ選択肢は古いことがある。
  // その間に元の作品のライセンスが変わっていれば、選び直してもらう。
  const licenseRefusal =
    failure.code === "license_not_allowed"
      ? readForkLicenseRefusal(body)
      : null;
  if (licenseRefusal !== null) {
    return new ForkError(LICENSE_CHANGED_MESSAGE, {
      ...failure,
      licenseRefusal,
    });
  }

  const message =
    failure.message ??
    (response.status === 401
      ? "派生させるにはログインが必要です"
      : `派生を作れませんでした (${response.status})`);
  return new ForkError(message, failure);
}

/**
 * フォークして、できた作品の ID を返す。失敗したら理由を持って投げる。
 *
 * **冪等ではない** (押すたびに Gist と作品が増える)。「1 つの作品から 2 つの派生」は
 * 正当な使い方なのでエンドポイントの側では止めず、二度押しは呼び出し側が塞ぐ。
 *
 * `license` は選んだライセンス (#289)。null は「未指定のまま」の明示 (未指定の親から
 * 派生させるときだけ選べる)。`undefined` なら本文に載せず、サーバの初期値 (親に揃える)
 * に任せる — 選択肢が 1 つしか無い (固定の) とき、ダイアログが古い値で固定していても
 * サーバの今の値で作れる。
 */
export async function forkSketch(
  sketchId: string,
  license: License | null | undefined
): Promise<string> {
  let response: Response;
  try {
    response = await fetch(
      `/api/sketches/${encodeURIComponent(sketchId)}/fork`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // 範囲の外ならサーバが 422 `license_not_allowed` で断り、今の範囲を添える。
        body: JSON.stringify(license === undefined ? {} : { license }),
      }
    );
  } catch {
    throw new ForkError("派生を作れませんでした。接続を確認してください");
  }

  if (!response.ok) throw await describeFailure(response);

  const body = (await response.json()) as ForkResponse;
  const id = body.sketch?.id;
  if (typeof id !== "string" || id === "") {
    throw new ForkError("派生を作れませんでした (応答を解釈できません)");
  }
  return id;
}
