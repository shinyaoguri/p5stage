/**
 * 配信用の中身の置き場 (R2)。
 *
 * キーに**リビジョン SHA を含めるので、書いたオブジェクトは二度と変わらない**。
 * 「古くなった複製」という状態が生まれないため、無効化の仕組みが要らない。
 * 過去リビジョンの再現 (要件 3.2) も、キーを変えるだけで同じ仕組みに乗る。
 *
 * ここに入るのは正本ではなく配信のためのコピー (ADR 0011)。失っても Gist から
 * 取り直せるので、読めなければ null を返して呼び出し側に埋め直させる。
 *
 * まとめて受け取った版は、1 つの組にして置く (#913 / ADR 0913)。どの組に入っているかは版の台帳
 * (`gist_revisions.pack`) が持つ。キーは組の最後の版の SHA で決まり、組も書いたら変わらない。
 */

import { parseSketchFiles, type SketchFiles } from "@p5stage/shared";

import { decodePack, encodePack, type PackedVersion } from "./revision-pack";

/** 版の中身を読む所。組に入った版を探すのに台帳も要る。 */
export interface RevisionSource {
  readonly db: D1Database;
  readonly bucket: R2Bucket;
}

/** 1 リビジョンのキー。gist の ID とリビジョンの組で一意になる。 */
export function revisionKey(gistId: string, revision: string): string {
  return `gists/${gistId}/${revision}.json`;
}

/**
 * 組のキー。`pack` は組の最後の版の SHA。版ごとのキーと同じ前置きに置くので、作品を消すときの一括の
 * 削除 (`purge.ts`) に入る。末尾が違うので、版ごとのコピーの走査 (`parseRevisionKey`) には入らない。
 */
export function packKey(gistId: string, pack: string): string {
  return `gists/${gistId}/${pack}.pack`;
}

/** キーの前置き。走査 (3-5b のバックフィル) はこの下だけを見る。 */
export const REVISION_KEY_PREFIX = "gists/";

/**
 * キーから `(gistId, revision)` を取り出す。形が違えば null (3-5b)。
 *
 * バックフィルは**書いた側の記録が無い**リビジョンを R2 から見つけ直すので、キーが
 * 唯一の手掛かりになる。`revisionKey` の逆で、両者がずれていないことは単体テストが
 * ラウンドトリップで確かめる。
 *
 * 想定外のキーを黙って捨てず null で返すのは、呼び出し側が「読めなかった数」を
 * 数えられるようにするため (勝手な形のオブジェクトが混ざっていることに気付ける)。
 */
export function parseRevisionKey(
  key: string
): { readonly gistId: string; readonly revision: string } | null {
  if (!key.startsWith(REVISION_KEY_PREFIX) || !key.endsWith(".json")) {
    return null;
  }

  const middle = key.slice(REVISION_KEY_PREFIX.length, -".json".length);
  const parts = middle.split("/");
  if (parts.length !== 2) return null;

  const [gistId, revision] = parts;
  if (!gistId || !revision) return null;

  return { gistId, revision };
}

/** 中身を書く。同じキーへの書き込みは同じ内容になるので、上書きを気にしない。 */
export async function putRevision(
  bucket: R2Bucket,
  gistId: string,
  revision: string,
  files: SketchFiles
): Promise<void> {
  await bucket.put(revisionKey(gistId, revision), JSON.stringify(files), {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
  });
}

/**
 * 版をまとめて 1 つの組として書く (古い順)。組の名前 (最後の版の SHA) を返す。SHA は親をたどって
 * 前の版まで含むので、同じ名前の組は必ず同じ中身になる。
 */
export async function putRevisionPack(
  bucket: R2Bucket,
  gistId: string,
  versions: readonly PackedVersion[]
): Promise<string> {
  const pack = versions.at(-1)?.revision;
  if (pack === undefined) throw new Error("空の組は書けない");
  await bucket.put(packKey(gistId, pack), await encodePack(versions), {
    httpMetadata: { contentType: "application/octet-stream" },
  });
  return pack;
}

/** 版ごとのコピー。無い・壊れているなら null。 */
async function readSingle(
  bucket: R2Bucket,
  gistId: string,
  revision: string
): Promise<SketchFiles | null> {
  const object = await bucket.get(revisionKey(gistId, revision));
  if (object === null) return null;

  try {
    return parseSketchFiles(JSON.parse(await object.text()));
  } catch {
    return null;
  }
}

/**
 * 1 つの Gist の版を続けて読む。最後に開いた組を覚えておき、同じ組の版は R2 へ行かずに返す。
 * 版の順に読む所 (Gist への送信・付け直し・書き出し) が、組を版の数だけ開き直さないため。
 *
 * 版ごとのコピーを先に探す。1 版ずつの保存・取り込み・以前からある版はここで終わり、台帳を引かない。
 */
export class RevisionReader {
  readonly #source: RevisionSource;
  readonly #gistId: string;
  /** 最後に開いた組。開いている途中のものも持ち、並べて読まれても 1 回だけ開く。 */
  #last: {
    readonly pack: string;
    readonly opening: Promise<ReadonlyMap<string, SketchFiles> | null>;
  } | null = null;

  constructor(source: RevisionSource, gistId: string) {
    this.#source = source;
    this.#gistId = gistId;
  }

  /**
   * 中身を読む。無い・壊れているなら null。
   *
   * 壊れていた場合に例外を投げないのは、**呼び出し側の次の一手が「無い」ときと
   * 同じ** (GitHub から取り直して埋める) ため。
   */
  async read(revision: string): Promise<SketchFiles | null> {
    const held = (await this.#last?.opening)?.get(revision);
    if (held !== undefined) return held;

    const { db, bucket } = this.#source;
    const single = await readSingle(bucket, this.#gistId, revision);
    if (single !== null) return single;

    const row = await db
      .prepare(
        `SELECT pack FROM gist_revisions WHERE gist_id = ? AND revision = ?`
      )
      .bind(this.#gistId, revision)
      .first<{ pack: string | null }>();
    if (row === null || row.pack === null) return null;
    if (this.#last?.pack !== row.pack) {
      this.#last = { pack: row.pack, opening: this.#open(row.pack) };
    }
    return (await this.#last.opening)?.get(revision) ?? null;
  }

  async #open(pack: string): Promise<ReadonlyMap<string, SketchFiles> | null> {
    const object = await this.#source.bucket.get(packKey(this.#gistId, pack));
    return object === null
      ? null
      : decodePack(new Uint8Array(await object.arrayBuffer()));
  }
}

/** 中身を 1 版だけ読む。無い・壊れているなら null (`RevisionReader.read`)。 */
export function getRevision(
  source: RevisionSource,
  gistId: string,
  revision: string
): Promise<SketchFiles | null> {
  return new RevisionReader(source, gistId).read(revision);
}
