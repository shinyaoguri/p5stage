/** コレクションを作る (#1526)。 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  parseNewCollection,
  userCollectionPath,
} from "../../../lib/collections/collection";
import {
  collectionWriter,
  readCollectionBody,
} from "../../../lib/collections/api";
import { createUserCollection } from "../../../lib/collections/store";
import {
  checkDailyLimit,
  creationLimitResponse,
} from "../../../lib/limits/response";

export const prerender = false;

export const POST: APIRoute = async ({ request, url }) => {
  const writer = await collectionWriter(request, url, { terms: true });
  if ("response" in writer) return writer.response;
  const body = await readCollectionBody(request, parseNewCollection);
  if ("response" in body) return body.response;

  const { user } = writer.session;
  const now = Date.now();
  const limited = await checkDailyLimit(env.DB, user.id, "create", 1, now);
  if (limited !== null) return limited;
  try {
    const id = await createUserCollection(
      env.DB,
      user.id,
      body.input.title,
      now
    );
    return Response.json(
      { id, path: userCollectionPath(user.login, id) },
      { status: 201, headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return creationLimitResponse(error);
  }
};
