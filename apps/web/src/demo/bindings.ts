/**
 * 本体が使う分だけの D1 と R2 の形。中身は `DemoStore` (store.ts) が持つ。
 *
 * 知らない使い方は黙って通さず投げる。デモでだけ違う動きをするより、止まる方が気付ける。
 */
import { env } from "cloudflare:workers";

import type {
  DemoObjectHead,
  DemoRange,
  DemoStatement,
  DemoStore,
  DemoValue,
} from "./store";

export function demoStore(): DurableObjectStub<DemoStore> {
  const { DEMO_STORE, P5STAGE_ENVIRONMENT } = env as unknown as {
    DEMO_STORE: DurableObjectNamespace<DemoStore>;
    P5STAGE_ENVIRONMENT: string;
  };
  // 場所を使い回すので PR ごとに分ける。移行か見本が変わったときも、古い表に新しいコードを当てず、
  // 新しい入れ物から始める。
  return DEMO_STORE.getByName(
    `${P5STAGE_ENVIRONMENT}:${import.meta.env.P5STAGE_DEMO_SEED}`
  );
}

function bindable(value: unknown): DemoValue {
  if (value === null || typeof value === "string") return value;
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof ArrayBuffer) return value;
  if (ArrayBuffer.isView(value))
    return value.buffer.slice(
      value.byteOffset,
      value.byteOffset + value.byteLength
    ) as ArrayBuffer;
  throw new TypeError(`D1_TYPE_ERROR: ${typeof value} は渡せません`);
}

class Statement {
  constructor(
    readonly sql: string,
    readonly params: readonly DemoValue[] = []
  ) {}

  bind(...values: unknown[]): Statement {
    return new Statement(this.sql, values.map(bindable));
  }

  plain(): DemoStatement {
    return { sql: this.sql, params: this.params };
  }

  async all() {
    return (await demoStore().query([this.plain()]))[0]!;
  }

  run() {
    return this.all();
  }

  async first(column?: string): Promise<unknown> {
    const row = (await this.all()).results[0];
    if (row === undefined) return null;
    if (column === undefined) return row;
    if (!(column in row)) throw new Error(`D1_COLUMN_NOTFOUND: ${column}`);
    return row[column];
  }
}

const database = {
  prepare: (sql: string) => new Statement(sql),
  batch: (statements: readonly Statement[]) =>
    demoStore().query(statements.map((statement) => statement.plain())),
};

async function bytesOf(body: unknown): Promise<ArrayBuffer> {
  if (body === null) return new ArrayBuffer(0);
  return new Response(body as BodyInit).arrayBuffer();
}

function describe(head: DemoObjectHead) {
  return {
    ...head,
    uploaded: new Date(head.uploaded),
    httpEtag: `"${head.etag}"`,
    version: head.etag,
    checksums: {},
    storageClass: "Standard",
    writeHttpMetadata(headers: Headers) {
      const type = head.httpMetadata.contentType;
      if (type !== undefined) headers.set("Content-Type", type);
      const cache = head.httpMetadata.cacheControl;
      if (cache !== undefined) headers.set("Cache-Control", cache);
    },
  };
}

/** `Range` のヘッダーを読む。形が違えば全部を返す (R2 と同じ)。 */
function rangeOf(range: unknown): DemoRange | null {
  if (range === undefined) return null;
  if (!(range instanceof Headers)) return range as DemoRange;
  const match = /^bytes=(\d*)-(\d*)$/.exec(range.get("Range") ?? "");
  if (match === null) return null;
  const [, from = "", to = ""] = match;
  if (from === "") return to === "" ? null : { suffix: Number(to) };
  const offset = Number(from);
  return to === "" ? { offset } : { offset, length: Number(to) - offset + 1 };
}

/** 手元に同じものがあるか。あれば R2 は本文の無い結果を返す。 */
function unchanged(condition: unknown, head: DemoObjectHead): boolean {
  if (condition === undefined) return false;
  if (!(condition instanceof Headers))
    throw new Error("デモの R2 は onlyIf をヘッダーでしか受けません");
  const tags = condition.get("If-None-Match");
  if (tags !== null)
    return tags
      .split(",")
      .map((tag) => tag.trim().replace(/^W\//, ""))
      .some((tag) => tag === "*" || tag === `"${head.etag}"`);
  const since = Date.parse(condition.get("If-Modified-Since") ?? "");
  return !Number.isNaN(since) && head.uploaded <= since;
}

function bucket(name: string) {
  return {
    async head(key: string) {
      const head = await demoStore().head(name, key);
      return head === null ? null : describe(head);
    },
    async get(
      key: string,
      options: { range?: unknown; onlyIf?: unknown } = {}
    ) {
      const head = await demoStore().head(name, key);
      if (head === null) return null;
      if (unchanged(options.onlyIf, head)) return describe(head);
      const found = await demoStore().read(name, key, rangeOf(options.range));
      if (found === null) return null;
      const body = new Response(found.bytes);
      return Object.assign(describe(found.head), {
        range: found.range,
        body: body.body,
        get bodyUsed() {
          return body.bodyUsed;
        },
        arrayBuffer: () => body.arrayBuffer(),
        bytes: async () => new Uint8Array(await body.arrayBuffer()),
        text: () => body.text(),
        json: () => body.json(),
        blob: () => body.blob(),
      });
    },
    async put(
      key: string,
      body: unknown,
      options: {
        httpMetadata?: Record<string, string>;
        customMetadata?: Record<string, string>;
        onlyIf?: unknown;
      } = {}
    ) {
      if (options.onlyIf !== undefined)
        throw new Error("デモの R2 は条件付きの書き込みを受けません");
      return describe(
        await demoStore().write(name, key, await bytesOf(body), {
          httpMetadata: { ...options.httpMetadata },
          customMetadata: { ...options.customMetadata },
        })
      );
    },
    delete: (keys: string | string[]) =>
      demoStore().remove(name, Array.isArray(keys) ? keys : [keys]),
    async list(
      options: { prefix?: string; cursor?: string; limit?: number } = {}
    ) {
      const page = await demoStore().list(
        name,
        options.prefix ?? "",
        options.cursor ?? "",
        options.limit ?? 1000
      );
      return {
        objects: page.objects.map(describe),
        delimitedPrefixes: [],
        ...(page.cursor === null
          ? { truncated: false }
          : { truncated: true, cursor: page.cursor }),
      };
    },
  };
}

export function demoBindings(): Record<string, unknown> {
  return { DB: database, CONTENT: bucket("content"), BLOBS: bucket("blobs") };
}
