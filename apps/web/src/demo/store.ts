/**
 * デモのデータ (D1・R2・偽 GitHub の Gist) を 1 つにまとめて持つ Durable Object。
 *
 * 本物の D1 と R2 を PR ごとに作って消すには、本番のデータにも届く権限を CI に渡すことになる。だからここに寄せる。
 */
import { DurableObject } from "cloudflare:workers";

import { handleDemoGitHub } from "./github";
import { DEMO_SEED_PATH, type DemoSeed } from "./seed";

export type DemoValue = string | number | null | ArrayBuffer;

export interface DemoStatement {
  readonly sql: string;
  readonly params: readonly DemoValue[];
}

export interface DemoMetadata {
  readonly httpMetadata: Record<string, string>;
  readonly customMetadata: Record<string, string>;
}

export interface DemoObjectHead extends DemoMetadata {
  readonly key: string;
  readonly size: number;
  readonly etag: string;
  readonly uploaded: number;
}

export interface DemoRange {
  readonly offset?: number;
  readonly length?: number;
  readonly suffix?: number;
}

/** 使われなくなってから消すまで。 */
const LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

/** 1 つのデモが持てる量。超えた書き込みは断る。 */
const MAX_BYTES = 256 * 1024 * 1024;

/** 1 行に置ける大きさ (2 MB) より小さく分ける。 */
const CHUNK_BYTES = 1024 * 1024;

const TABLES = `
CREATE TABLE demo_objects (
  bucket TEXT NOT NULL, key TEXT NOT NULL, size INTEGER NOT NULL, etag TEXT NOT NULL,
  uploaded INTEGER NOT NULL, metadata TEXT NOT NULL, PRIMARY KEY (bucket, key));
CREATE TABLE demo_chunks (
  bucket TEXT NOT NULL, key TEXT NOT NULL, position INTEGER NOT NULL, bytes BLOB NOT NULL,
  PRIMARY KEY (bucket, key, position));
CREATE TABLE demo_gists (
  id TEXT PRIMARY KEY, version TEXT NOT NULL, owner_id INTEGER NOT NULL, owner_login TEXT NOT NULL,
  description TEXT NOT NULL, is_public INTEGER NOT NULL, files TEXT NOT NULL);
CREATE TABLE demo_gist_versions (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT, gist_id TEXT NOT NULL, version TEXT NOT NULL,
  files TEXT NOT NULL, committed_at TEXT NOT NULL);
`;

export class DemoStore extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(async () => {
      await this.#seed();
      // 起きるたびに期限を延ばす。数時間おきにしか書かない。
      const alarm = await ctx.storage.getAlarm();
      const next = Date.now() + LIFETIME_MS;
      if (alarm === null || alarm < next - LIFETIME_MS / 28)
        await ctx.storage.setAlarm(next);
    });
  }

  /** 見本も消える。もう一度開かれたら、見本から作り直す。 */
  override async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
    this.ctx.abort("デモの期限が切れました");
  }

  async #seed(): Promise<void> {
    const sql = this.ctx.storage.sql;
    const [ready] = sql
      .exec("SELECT 1 FROM sqlite_master WHERE name = 'demo_objects'")
      .toArray();
    if (ready !== undefined) return;

    const assets = (this.env as unknown as { ASSETS: Fetcher }).ASSETS;
    const response = await assets.fetch(
      `https://assets.local${DEMO_SEED_PATH}`
    );
    if (!response.ok) throw new Error(`見本を読めません (${response.status})`);
    const seed = await response.json<DemoSeed>();
    const objects = await Promise.all(
      seed.objects.map(async (object) => {
        const bytes = Uint8Array.from(atob(object.base64), (c) =>
          c.charCodeAt(0)
        ).buffer;
        return { ...object, bytes, etag: await etagOf(bytes) };
      })
    );
    // 途中で落ちたら何も残さず、次の要求でやり直す。
    this.ctx.storage.transactionSync(() => {
      for (const statements of seed.sql) sql.exec(statements);
      sql.exec(TABLES);
      for (const { key, type, bytes, etag } of objects)
        this.#put("content", key, bytes, etag, {
          httpMetadata: { contentType: type },
          customMetadata: {},
        });
      for (const gist of seed.gists)
        sql.exec(
          "INSERT INTO demo_gists VALUES (?, ?, ?, ?, ?, ?, ?)",
          gist.id,
          gist.version,
          gist.ownerId,
          gist.ownerLogin,
          gist.description,
          gist.isPublic ? 1 : 0,
          JSON.stringify(gist.files)
        );
    });
  }

  /** 偽 GitHub への要求 (`worker.ts` が振り向ける)。 */
  override fetch(request: Request): Promise<Response> {
    return handleDemoGitHub(request, this.ctx.storage.sql);
  }

  /** D1 の `batch` と同じく、1 つでも失敗したら全部を戻す。 */
  query(statements: readonly DemoStatement[]) {
    const sql = this.ctx.storage.sql;
    return this.ctx.storage.transactionSync(() =>
      statements.map((statement) => {
        const before = totalChanges(sql);
        const cursor = sql.exec(statement.sql, ...statement.params);
        const results = cursor.toArray();
        const wrote = totalChanges(sql) > before;
        return {
          success: true as const,
          results,
          meta: {
            duration: 0,
            rows_read: cursor.rowsRead,
            rows_written: cursor.rowsWritten,
            // `changes()` は読み出しの後も前の値を返す。書いていなければ 0 にする。
            changes: wrote
              ? sql.exec<{ n: number }>("SELECT changes() AS n").one().n
              : 0,
          },
        };
      })
    );
  }

  head(bucket: string, key: string): DemoObjectHead | null {
    const [row] = this.ctx.storage.sql
      .exec(
        "SELECT * FROM demo_objects WHERE bucket = ? AND key = ?",
        bucket,
        key
      )
      .toArray();
    return row === undefined ? null : headOf(row);
  }

  read(bucket: string, key: string, range: DemoRange | null) {
    const head = this.head(bucket, key);
    if (head === null) return null;
    const whole = new Uint8Array(head.size);
    let position = 0;
    for (const { bytes } of this.ctx.storage.sql.exec<{ bytes: ArrayBuffer }>(
      "SELECT bytes FROM demo_chunks WHERE bucket = ? AND key = ? ORDER BY position",
      bucket,
      key
    )) {
      whole.set(new Uint8Array(bytes), position);
      position += bytes.byteLength;
    }
    const offset =
      range?.suffix === undefined
        ? Math.min(range?.offset ?? 0, head.size)
        : Math.max(head.size - range.suffix, 0);
    const length = Math.min(range?.length ?? head.size, head.size - offset);
    return {
      head,
      range: { offset, length },
      bytes: whole.slice(offset, offset + length).buffer,
    };
  }

  async write(
    bucket: string,
    key: string,
    bytes: ArrayBuffer,
    metadata: DemoMetadata
  ): Promise<DemoObjectHead> {
    if (this.ctx.storage.sql.databaseSize + bytes.byteLength > MAX_BYTES)
      throw new Error("デモに置ける量を超えました");
    const etag = await etagOf(bytes);
    this.ctx.storage.transactionSync(() =>
      this.#put(bucket, key, bytes, etag, metadata)
    );
    return this.head(bucket, key)!;
  }

  #put(
    bucket: string,
    key: string,
    bytes: ArrayBuffer,
    etag: string,
    metadata: DemoMetadata
  ): void {
    const sql = this.ctx.storage.sql;
    this.remove(bucket, [key]);
    sql.exec(
      "INSERT INTO demo_objects VALUES (?, ?, ?, ?, ?, ?)",
      bucket,
      key,
      bytes.byteLength,
      etag,
      Date.now(),
      JSON.stringify(metadata)
    );
    for (let at = 0; at < bytes.byteLength; at += CHUNK_BYTES)
      sql.exec(
        "INSERT INTO demo_chunks VALUES (?, ?, ?, ?)",
        bucket,
        key,
        at,
        bytes.slice(at, at + CHUNK_BYTES)
      );
  }

  remove(bucket: string, keys: readonly string[]): void {
    for (const key of keys)
      for (const table of ["demo_objects", "demo_chunks"])
        this.ctx.storage.sql.exec(
          `DELETE FROM ${table} WHERE bucket = ? AND key = ?`,
          bucket,
          key
        );
  }

  list(bucket: string, prefix: string, after: string, limit: number) {
    const rows = this.ctx.storage.sql
      .exec(
        `SELECT * FROM demo_objects
          WHERE bucket = ? AND substr(key, 1, ?) = ? AND key > ? ORDER BY key LIMIT ?`,
        bucket,
        prefix.length,
        prefix,
        after,
        limit + 1
      )
      .toArray()
      .map(headOf);
    const objects = rows.slice(0, limit);
    return {
      objects,
      cursor: rows.length > limit ? objects.at(-1)!.key : null,
    };
  }
}

function headOf(row: Record<string, SqlStorageValue>): DemoObjectHead {
  return {
    key: String(row.key),
    size: Number(row.size),
    etag: String(row.etag),
    uploaded: Number(row.uploaded),
    ...(JSON.parse(String(row.metadata)) as DemoMetadata),
  };
}

function totalChanges(sql: SqlStorage): number {
  return sql.exec<{ n: number }>("SELECT total_changes() AS n").one().n;
}

async function etagOf(bytes: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...digest.subarray(0, 16)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
