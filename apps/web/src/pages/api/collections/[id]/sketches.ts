/** コレクションに作品を足す (#1526)。並べ替えと外すのは `PATCH /api/collections/:id`。 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  collectionIdOf,
  collectionWriter,
  done,
  readCollectionBody,
} from "../../../../lib/collections/api";
import {
  COLLECTION_ITEMS_MAX,
  parseAddedSketches,
} from "../../../../lib/collections/collection";
import { addCollectionSketches } from "../../../../lib/collections/store";
import { jsonError } from "../../../../lib/http/api";

export const prerender = false;

export const POST: APIRoute = async ({ request, url, params }) => {
  const writer = await collectionWriter(request, url, { terms: true });
  if ("response" in writer) return writer.response;
  const id = collectionIdOf(params.id);
  if (id === null) return jsonError(404, "not_found");
  const body = await readCollectionBody(request, (value) =>
    parseAddedSketches(value, url.origin)
  );
  if ("response" in body) return body.response;
  const result = await addCollectionSketches(
    env.DB,
    id,
    writer.session.user.id,
    body.input,
    Date.now()
  );
  switch (result) {
    case "added":
      return done();
    case "not_found":
      return jsonError(404, "not_found");
    case "not_addable":
      return jsonError(
        409,
        "not_addable",
        "置けるのは、保存した自分の作品と、公開されている作品です"
      );
    case "full":
      return jsonError(
        409,
        "collection_full",
        `1 つのコレクションに置けるのは ${COLLECTION_ITEMS_MAX} 作品までです`
      );
  }
};
