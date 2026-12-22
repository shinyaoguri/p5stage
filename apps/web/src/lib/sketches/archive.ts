/**
 * 作品を ZIP 一つで手元に取り出す (#1170 / ADR 1170)。
 *
 * 入れるのは **p5stage に保存済みの最新版** の 1 版分。Gist への同期を待たず、未同期の
 * 途中の版や履歴は入れない (#908 の 2026-12-20 の決定)。中身は版ごとに不変の R2 のコピーを
 * 1 つ読むだけなので、取得中に新しい版が保存されても別の版の中身は混ざらない。
 *
 * ZIP の中身 (作品名のフォルダ 1 つの中に平坦に置く):
 * - コピーのファイル一式 (`assets.json` を含む)
 * - `LICENSE` (Gist に書くのと同じ中身。コピーには載らないので組み立てる)
 * - `assets.json` の素材。作品はマニフェストの名前で参照するので、同じ階層に置けば
 *   手元で `index.html` を開いても `loadImage("cat.png")` がそのまま通る
 *
 * Gist にだけある、中身を読めないファイル (1MB 超・テキストでない — #1020 / #1187) はコピーに中身が無いので入らない。
 * エディタが読み込み時に知っている名前で知らせる。
 */

import {
  LICENSE_FILE,
  readAssetManifest,
  type SketchFiles,
} from "@p5stage/shared";

import { MAX_ZIP_BYTES, estimateZipBytes, type ZipEntry } from "../archive/zip";
import { blobKey } from "../assets/blob-store";
import { lastRevision } from "./gist-outbox";
import { getRevision } from "./revision-store";
import type { Sketch } from "./sketch";

const encoder = new TextEncoder();

/** フォルダ名の長さの上限 (文字)。展開先のパスが長くなりすぎないように。 */
const MAX_FOLDER_CHARS = 80;

/**
 * いま「保存済みの最新版」とする版。保存したことが無ければ null。
 *
 * エディタの読み込み (`api/sketches/[id]/files.ts` の GET) と同じ決め方にする:
 * - 凍結した作品 (Gist が消えた) は R2 に残る `current_revision`
 * - 同期を始めた Gist (#1014) は控えの末尾 (無ければ Gist に届いた先端)
 * - それ以外は保存のたびに進む `current_revision`
 */
export async function latestSavedRevision(
  db: D1Database,
  sketch: Pick<Sketch, "gistId" | "currentRevision" | "gistDeletedAt">
): Promise<string | null> {
  if (sketch.gistId === null) return null;
  if (sketch.gistDeletedAt !== null) return sketch.currentRevision;
  return (await lastRevision(db, sketch.gistId)) ?? sketch.currentRevision;
}

/**
 * ZIP のフォルダ名。作品名からファイル名に使えない文字を除く。残らなければ作品 ID。
 *
 * OS ごとに使えない文字 (`\ / : * ? " < > |`)・制御文字と、先頭・末尾の点と空白を除く。
 */
export function archiveFolderName(title: string, sketchId: string): string {
  const cleaned = title
    .normalize("NFC")
    .replace(/[\\/:*?"<>|\p{Cc}]/gu, " ")
    .replace(/\s+/gu, " ")
    .replace(/^[\s.]+|[\s.]+$/gu, "");
  const clipped = Array.from(cleaned)
    .slice(0, MAX_FOLDER_CHARS)
    .join("")
    .replace(/[\s.]+$/u, "");
  return clipped === "" ? sketchId : clipped;
}

/**
 * `Content-Disposition` の値。古い受け手向けに ASCII だけの名前も添え、日本語の名前は
 * RFC 5987 の `filename*` で渡す。
 */
export function archiveContentDisposition(
  folder: string,
  sketchId: string
): string {
  const ascii = `p5stage-${sketchId}.zip`;
  const encoded = encodeURIComponent(`${folder}.zip`).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** ZIP を作るのに要るもの。テストでは偽物を渡す。 */
export interface ArchiveDeps {
  readonly db: D1Database;
  /** 版のコピー (`CONTENT`)。 */
  readonly content: R2Bucket;
  /** 素材の正本 (`BLOBS`)。 */
  readonly blobs: R2Bucket;
}

export interface ArchiveInput {
  readonly sketch: Pick<Sketch, "id" | "title" | "gistId">;
  readonly revision: string;
  /** その版の中身から `LICENSE` の本文を組む (`licenseTextFor`)。 */
  readonly license: (files: SketchFiles) => Promise<string>;
  /** 版の時刻が台帳に無いときに使う時刻。 */
  readonly now: number;
}

export type ArchivePlan =
  | {
      readonly ok: true;
      readonly folder: string;
      readonly entries: readonly ZipEntry[];
      /** ZIP の各項目の時刻。その版を p5stage が受け取った時刻。 */
      readonly modifiedAt: number;
    }
  | {
      readonly ok: false;
      /**
       * - `not_saved`: Gist が無い (保存したことが無い)
       * - `unknown_revision`: その作品の版のコピーが無い (他の作品の版・消えた版を含む)
       * - `broken_manifest`: 版の `assets.json` が読めない
       * - `missing_asset`: 素材の正本が無い・大きさが合わない
       * - `too_large`: 4GB を超える
       */
      readonly reason:
        | "not_saved"
        | "unknown_revision"
        | "broken_manifest"
        | "missing_asset"
        | "too_large";
    };

/** 版を p5stage が受け取った時刻 (台帳)。無ければ null。 */
async function revisionTime(
  db: D1Database,
  gistId: string,
  revision: string
): Promise<number | null> {
  const row = await db
    .prepare(
      "SELECT created_at FROM gist_revisions WHERE gist_id = ? AND revision = ?"
    )
    .bind(gistId, revision)
    .first<{ created_at: number }>();
  return row?.created_at ?? null;
}

/**
 * 1 つの版を ZIP にする段取りを組む。中身はまだ流さない — 素材は在るかと大きさだけを
 * 先に確かめ、流し始めてから欠けて壊れた ZIP になる場合を減らす。
 *
 * **持ち主かどうかは見ない**。呼ぶ側 (API) が先に確かめる。版は `sketch.gistId` の
 * コピーからしか読まないので、他の作品の版を名指ししても `unknown_revision` になる。
 */
export async function prepareArchive(
  deps: ArchiveDeps,
  input: ArchiveInput
): Promise<ArchivePlan> {
  const { sketch, revision } = input;
  if (sketch.gistId === null) return { ok: false, reason: "not_saved" };

  const files = await getRevision(deps.content, sketch.gistId, revision);
  if (files === null) return { ok: false, reason: "unknown_revision" };

  const manifest = readAssetManifest(files);
  if (manifest !== null && !manifest.ok) {
    return { ok: false, reason: "broken_manifest" };
  }
  const assets =
    manifest === null ? [] : Object.entries(manifest.manifest.assets);

  const heads = await Promise.all(
    assets.map(([, asset]) => deps.blobs.head(blobKey(asset.sha256)))
  );
  if (
    heads.some((head, i) => head === null || head.size !== assets[i]![1].size)
  ) {
    return { ok: false, reason: "missing_asset" };
  }

  const folder = archiveFolderName(sketch.title, sketch.id);
  const texts: ZipEntry[] = Object.keys(files)
    .sort()
    .map((name) => ({
      name: `${folder}/${name}`,
      kind: "deflate",
      data: encoder.encode(files[name]!),
    }));
  const license: ZipEntry = {
    name: `${folder}/${LICENSE_FILE}`,
    kind: "deflate",
    data: encoder.encode(await input.license(files)),
  };
  const blobs = deps.blobs;
  const media: ZipEntry[] = assets
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, asset]) => ({
      name: `${folder}/${name}`,
      kind: "store",
      size: asset.size,
      open: async () => {
        const object = await blobs.get(blobKey(asset.sha256));
        if (object === null) throw new Error(`素材の正本がありません: ${name}`);
        return object.body;
      },
    }));

  const entries = [...texts, license, ...media];
  if (estimateZipBytes(entries) > MAX_ZIP_BYTES) {
    return { ok: false, reason: "too_large" };
  }

  return {
    ok: true,
    folder,
    entries,
    modifiedAt:
      (await revisionTime(deps.db, sketch.gistId, revision)) ?? input.now,
  };
}
