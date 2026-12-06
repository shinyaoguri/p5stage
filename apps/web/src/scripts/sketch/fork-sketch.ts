/**
 * 作品をフォークする側の口 (Phase 4-3)。
 *
 * GitHub を叩くのはサーバ (ADR 0010)。ここが相手にするのは自分のオリジンの口だけで、
 * 持つのは**失敗をその人の次の一手に変えること** (`gist-adopt.ts` と同じ役)。
 */

import type { License } from "../../lib/sketches/license";
import { readFailureResponse } from "../legal/terms-required";

/** フォークできなかった理由。利用者に見せる文言にする。 */
export class ForkError extends Error {
  /** API のエラーの種類。通信の失敗など、応答が無いときは null。 */
  readonly code: string | null;
  /**
   * 利用規約への同意が要ると断られたときの、同意を求めている版 (#290)。
   * 同意してもらえれば、同じフォークをやり直せる。
   */
  readonly termsVersion: string | null;

  constructor(
    message: string,
    detail: {
      readonly code?: string | null;
      readonly termsVersion?: string | null;
    } = {}
  ) {
    super(message);
    this.name = "ForkError";
    this.code = detail.code ?? null;
    this.termsVersion = detail.termsVersion ?? null;
  }
}

interface ForkResponse {
  readonly sketch?: { readonly id?: string };
}

/** 失敗の応答を、その人が次に何をすればいいか分かる理由にする。 */
async function describeFailure(response: Response): Promise<ForkError> {
  const failure = await readFailureResponse(response);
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
 * 正当な使い方なので口の側では止めず、二度押しは呼び出し側が塞ぐ。
 */
export async function forkSketch(
  sketchId: string,
  license: License | null
): Promise<string> {
  let response: Response;
  try {
    response = await fetch(
      `/api/sketches/${encodeURIComponent(sketchId)}/fork`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // 選んだライセンス (#289)。null は「未指定のまま」の明示 (未指定の親から
        // 派生させるときだけ選べる)。範囲の外ならサーバが 422 `license_not_allowed` で
        // 断り、その文言がダイアログに出る。
        body: JSON.stringify({ license }),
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
