/** 利用者が持つコレクションの API の入口 (#1526)。どれも本人のログインと、この環境での提供が要る。 */

import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
  requireTermsAccepted,
} from "../http/api";
import { canUseOperation } from "../release/access";
import type { ActiveSession } from "../session/store";
import { isStudioId } from "../studios/id";
import { StudioInputError } from "../studios/input";

type Refused = { readonly response: Response };

/** 書き込んでよい本人か。`terms` は、題や説明を外へ出す操作で立てる (消すだけなら要らない)。 */
export async function collectionWriter(
  request: Request,
  url: URL,
  { terms }: { readonly terms: boolean }
): Promise<{ readonly session: ActiveSession } | Refused> {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return { response: foreign };
  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth;
  if (!canUseOperation(request, auth.session, { kind: "collection.edit" })) {
    return {
      response: jsonError(
        403,
        "collection_unavailable",
        "この環境ではコレクションを使えません"
      ),
    };
  }
  if (terms) {
    const accepted = await requireTermsAccepted(auth.session);
    if ("response" in accepted) return accepted;
  }
  return auth;
}

/** 本文を読む。受け取れない値なら 400。 */
export async function readCollectionBody<T>(
  request: Request,
  parse: (body: unknown) => T
): Promise<{ readonly input: T } | Refused> {
  const read = await readJsonBody(request);
  if ("response" in read) return read;
  try {
    return { input: parse(read.body) };
  } catch (error) {
    if (!(error instanceof StudioInputError)) throw error;
    return { response: jsonError(400, "invalid_input", error.message) };
  }
}

/** URL の ID。形が違えば null (呼び出し側は 404)。 */
export function collectionIdOf(value: string | undefined): string | null {
  return value !== undefined && isStudioId(value) ? value : null;
}

export const done = (status = 204): Response =>
  new Response(null, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
