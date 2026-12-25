/**
 * 作品の保存を受ける口 (`api/sketches/[id]/files.ts`・`runs.ts`) に共通の、本文の読み取りと応答。
 *
 * 1 版ずつの保存とまとめての保存 (#913) で、受け付ける中身と断り方を同じにするためにここへ置く。
 */

import { env } from "cloudflare:workers";
import {
  isReservedFileName,
  LICENSE_FILE,
  MAX_USER_FILE_COUNT,
  parseSketchFiles,
  validateSketchFiles,
  type SketchFiles,
} from "@p5stage/shared";

import { checkManifest, unclaimedMessage } from "../assets/manifest-check";
import { unclaimedDigests } from "../assets/store";
import { jsonError } from "../http/api";

import { unsavableFileNames } from "./gist-payload";
import type { SyncSignal } from "./gist-sync-queue";
import { readSyncView, type SyncView } from "./push-save-flow";

/** 見つからない。**他人のものだった場合もこれを返す** (存在を漏らさない)。 */
export function notFound(): Response {
  return jsonError(404, "not_found", "作品が見つかりません");
}

/** 凍結した作品への保存を断る。GitHub には行かない。 */
export function gistDeleted(): Response {
  return jsonError(
    409,
    "gist_deleted",
    "GitHub 上で Gist が削除されたため、この作品はもう編集できません。続けるには新しいスケッチを作ってください"
  );
}

/**
 * 編集元の版が今の Gist と違う (#664)。書き込まずに断る。
 *
 * 古い版の上で書いた一式をそのまま送ると、その後に別のタブや GitHub で足された
 * ファイルが「エディタで消したもの」に見えて Gist から消える。今の版を返し、手元の編集と
 * 突き合わせてから送り直させる (エディタの `mergeSketchFiles`)。
 */
export function revisionConflict(currentRevision: string): Response {
  return Response.json(
    {
      error: "revision_conflict",
      message:
        "別のタブか GitHub で、この作品が先に保存されました。最新の版と合わせてから保存し直してください",
      currentRevision,
    },
    { status: 409, headers: { "Cache-Control": "private, no-store" } }
  );
}

/** 本文の `baseRevision`。無い・文字列でなければ null。 */
export function readBaseRevision(body: unknown): string | null {
  const value = (body ?? {}) as { baseRevision?: unknown };
  return typeof value.baseRevision === "string" && value.baseRevision !== ""
    ? value.baseRevision
    : null;
}

export function noStore(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

/** 本文から保存するファイル構成を取り出す。読めなければ理由を返す。 */
export function readFiles(
  body: unknown
): { files: SketchFiles } | { response: Response } {
  const source = (body ?? {}) as { files?: unknown };
  const files = parseSketchFiles(source.files);
  if (files === null) {
    return {
      response: jsonError(400, "invalid_files", "ファイル構成が不正です"),
    };
  }

  const errors = validateSketchFiles(files);
  if (errors.length > 0) {
    return { response: jsonError(400, "invalid_files", errors.join(" / ")) };
  }

  // `LICENSE` は p5stage が D1 のライセンスから書き出すコピー (#289 / ADR 0044)。作者の
  // ファイルとして受けると、次の保存でそのコピーに上書きされて黙って消える。
  const reserved = Object.keys(files).filter(isReservedFileName);
  if (reserved.length > 0) {
    return {
      response: jsonError(
        400,
        "reserved_file_name",
        `${reserved.join(", ")} は p5stage が作品のライセンスを書く名前 (${LICENSE_FILE}) と重なります。名前を変えてください`
      ),
    };
  }

  // `LICENSE` の 1 ファイル分を空けておく。Gist API が返すのは 300 ファイルまでで、利用者の
  // ファイルで埋めると `LICENSE` と合わせて読み出しからあふれる。ライセンスが未指定の作品
  // (`LICENSE` を書かない) でも同じ上限にする — 後から選んだ途端に保存できなくなるより、
  // 上限が 1 つ低い方が分かりやすい。
  if (Object.keys(files).length > MAX_USER_FILE_COUNT) {
    return {
      response: jsonError(
        400,
        "invalid_files",
        `ファイル数が上限 (${MAX_USER_FILE_COUNT}) を超えています: ${Object.keys(files).length}`
      ),
    };
  }

  // Gist は中身が空・空白だけのファイルを受け付けない (ADR 0010)。
  const unsavable = unsavableFileNames(files);
  if (unsavable.length > 0) {
    return {
      response: jsonError(
        400,
        "empty_file",
        `中身が空のファイルは保存できません: ${unsavable.join(", ")}`
      ),
    };
  }

  return { files };
}

/**
 * Gist へ後から送る作品の同期の様子 (#1041)。応答の `sync` に載せ、エディタが保存のボタンの
 * 説明に、作者の操作が要るときの案内を出す (#1188)。**読めなくても保存・読み込みは成功にする** — 版は控えに
 * 残っていて、エディタは様子を出さないだけ。
 */
export async function syncViewOrNull(
  ownerId: number,
  gistId: string,
  signal: SyncSignal | null = null
): Promise<SyncView | null> {
  try {
    return await readSyncView(ownerId, gistId, signal);
  } catch (error) {
    console.error("Gist への同期の様子を読めませんでした", gistId, error);
    return null;
  }
}

/**
 * 中身を読めずに Gist に残しているファイルと同じ名前の保存 (#1020 / #1187)。エディタはその
 * 中身を持たないので、どちらを残すかを黙って決めずに、名前を変えてもらう。
 *
 * 新しく作ったファイルのほか、画像を base64 の文字列として読んでいた頃 (#1187 より前) から
 * 開いているエディタや下書きもここに当たる。
 */
export function keptFileConflict(names: readonly string[]): Response {
  return jsonError(
    400,
    "kept_file",
    `Gist にある、読み込めないファイル (大きすぎるか、テキストでないもの) と同じ名前では保存できません。名前を変えるか削除してください: ${names.join(", ")}`
  );
}

/** コピーを書けず、版をどこにも残せなかった。Gist へ後から送る保存 (#1014) だけが返す。 */
export function revisionUnstored(): Response {
  return jsonError(
    503,
    "save_unavailable",
    "保存できませんでした。少し時間をおいて保存し直してください"
  );
}

/**
 * 作者の明示の保存か (#1017)。エディタが付ける。Gist へ後から送る保存では、その版を急ぎにして
 * 間隔を待たずに送る。PATCH の経路では使わない (その場で Gist へ書く)。
 */
export function readUrgent(body: unknown): boolean {
  return (body as { urgent?: unknown } | null)?.urgent === true;
}

/**
 * アセットの一覧 (assets.json) を確かめる (Phase 3-2)。断るなら応答を返す。
 *
 * 保存できてしまうと**正本の Gist に壊れたまま残る**ので、GitHub へ送る前に見る。
 * 参照している blob を持ち込んでいるかは台帳に聞く — 所有していない blob を
 * 参照できると、クォータを使わずにアセットを持つ作品が作れてしまう (ADR 0003 の補足)。
 */
export async function checkManifestOwnership(
  userId: number,
  files: SketchFiles
): Promise<Response | null> {
  const [refused] = await checkManifests(userId, [files]);
  return refused?.response ?? null;
}

/** まとめて受け取った版のうち、断る版 1 つ。 */
export interface RefusedRun {
  /** 何番目の版か。 */
  readonly index: number;
  readonly response: Response;
}

/**
 * 版ごとに `assets.json` を確かめ、断る最初の版を返す (無ければ空)。所有は全部の版の分を 1 回で
 * 引く。続けて実行した版の素材は、ほとんど同じなので。
 */
export async function checkManifests(
  userId: number,
  versions: readonly SketchFiles[]
): Promise<readonly RefusedRun[]> {
  const checks = versions.map(checkManifest);
  const digests = checks.flatMap((c) => (c.kind === "ok" ? c.digests : []));
  const unclaimed = new Set(
    digests.length === 0
      ? []
      : await unclaimedDigests(env.DB, userId, [...new Set(digests)])
  );
  for (const [index, check] of checks.entries()) {
    if (check.kind === "absent") continue;
    if (check.kind === "invalid") {
      const response = jsonError(400, "invalid_manifest", check.message);
      return [{ index, response }];
    }
    const missing = check.digests.filter((digest) => unclaimed.has(digest));
    if (missing.length > 0) {
      const message = unclaimedMessage(missing.length);
      return [{ index, response: jsonError(400, "unknown_asset", message) }];
    }
  }
  return [];
}

/**
 * 編集元の版を添えずに来た保存 (#664)。版の分からない一式で差分を作ると、知らない
 * ファイルを消してしまうので受けない。添えないのは、この変更より前に読み込んだ
 * エディタだけ (編集は下書きに残っている)。
 */
export function revisionRequired(): Response {
  return jsonError(
    400,
    "revision_required",
    "エディタが古いままです。ページを読み込み直してください (編集は下書きに残っています)"
  );
}
