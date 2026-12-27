/** コレクションを書き換える・消す (#1526)。作品そのものには触らない。 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  collectionIdOf,
  collectionWriter,
  done,
  readCollectionBody,
} from "../../../../lib/collections/api";
import { parseCollectionChanges } from "../../../../lib/collections/collection";
import {
  deleteUserCollection,
  updateUserCollection,
} from "../../../../lib/collections/store";
import { jsonError } from "../../../../lib/http/api";

export const prerender = false;

export const PATCH: APIRoute = async ({ request, url, params }) => {
  const writer = await collectionWriter(request, url, { terms: true });
  if ("response" in writer) return writer.response;
  const id = collectionIdOf(params.id);
  if (id === null) return jsonError(404, "not_found");
  const body = await readCollectionBody(request, parseCollectionChanges);
  if ("response" in body) return body.response;
  const { id: ownerId } = writer.session.user;
  const now = Date.now();
  return (await updateUserCollection(env.DB, id, ownerId, body.input, now))
    ? done()
    : jsonError(404, "not_found");
};

export const DELETE: APIRoute = async ({ request, url, params }) => {
  const writer = await collectionWriter(request, url, { terms: false });
  if ("response" in writer) return writer.response;
  const id = collectionIdOf(params.id);
  return id !== null &&
    (await deleteUserCollection(env.DB, id, writer.session.user.id, Date.now()))
    ? done()
    : jsonError(404, "not_found");
};
