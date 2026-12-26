/**
 * 作品をフォークする操作のクライアント側 (Phase 4-3)。
 *
 * GitHub を叩くのはサーバ (ADR 0010)。ここが相手にするのは自分のオリジンの API だけで、
 * 持つのは**失敗をその人の次の一手に変えること**。
 */

import { sketchMessages } from "../../lib/i18n/sketch";
import type { ForkInput } from "../../lib/sketches/fork";
import { apiMessage, pageLocale } from "../ui/page-locale";
import { readApiFailure } from "../legal/terms-required";

const t = sketchMessages(pageLocale());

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
  const body: unknown = await response.json().catch(() => null);
  const failure = readApiFailure(body);

  const message =
    apiMessage(body) ?? (response.status === 401 ? t.forkLogIn : t.forkFailed);
  return new ForkError(message, failure);
}

/**
 * フォークして、できた作品の ID を返す。失敗したら理由を持って投げる。
 *
 * **冪等ではない** (押すたびに Gist と作品が増える)。「1 つの作品から 2 つの派生」は
 * 正当な使い方なのでエンドポイントの側では止めず、二度押しは呼び出し側が塞ぐ。
 */
export async function forkSketch(
  sketchId: string,
  input: ForkInput
): Promise<string> {
  let response: Response;
  try {
    response = await fetch(
      `/api/sketches/${encodeURIComponent(sketchId)}/fork`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }
    );
  } catch {
    throw new ForkError(t.forkFailed);
  }

  if (!response.ok) throw await describeFailure(response);

  const body = (await response.json()) as ForkResponse;
  const id = body.sketch?.id;
  if (typeof id !== "string" || id === "") {
    throw new ForkError(t.forkFailed);
  }
  return id;
}
