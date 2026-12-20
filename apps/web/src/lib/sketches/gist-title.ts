/**
 * 作品名と AI の関与の申告を Gist の見出しへ写す (#303 / ADR 0046 / ADR 0071)。
 *
 * gist.github.com の見出しはタイトルファイル (`!<作品名>.md`) なので、作品名を変えたら
 * 保存を待たずに書き換える。保存のエンドポイントはコードを変えたときしか走らないので、
 * 名前だけを変えると古い見出しが残り続けるため。
 */

import { env } from "cloudflare:workers";
import { requireGist } from "./gist-binding";
import { fetchGist, updateGist, type GistRevision } from "../github/gist";

import type { AiInvolvement } from "./ai-involvement";
import { buildTitleFiles, gistDescription } from "./gist-payload";

export interface WriteGistTitleOptions {
  /** GitHub API の宛先 (`origins.ts`)。 */
  readonly apiOrigin: string;
  readonly token: string;
  readonly ownerId: number;
  readonly sketchId: string;
  readonly gistId: string;
  /** 今の作品名 (D1)。 */
  readonly title: string;
  /** 今の AI の関与の申告 (D1)。タイトルファイルに 1 行で写す (ADR 0071)。 */
  readonly aiInvolvement: AiInvolvement | null;
}

/**
 * Gist のタイトルファイルと description を今の作品名に揃える。
 *
 * 今の Gist を読んでから書く。消す対象 (今の名前でないタイトルファイル) と、上書きしない
 * 対象 (同じ名前の作者のファイル) は Gist の今の中身からしか分からない — 保存の
 * エンドポイントと同じ理由で、前の作品名を D1 に持たない。送るのはタイトルファイルと description だけで、
 * 作者のファイルには触れない (PATCH は送らなかったファイルを残す)。
 */
export async function writeGistTitle(
  options: WriteGistTitleOptions
): Promise<GistRevision> {
  await requireGist(env.DB, {
    id: options.sketchId,
    ownerId: options.ownerId,
    gistId: options.gistId,
  });
  const current = await fetchGist(
    options.apiOrigin,
    options.token,
    options.gistId,
    options.ownerId
  );
  return updateGist({
    ownerId: options.ownerId,
    apiOrigin: options.apiOrigin,
    token: options.token,
    gistId: options.gistId,
    files: buildTitleFiles(current, options.title, options.aiInvolvement),
    description: gistDescription(options.title),
  });
}
