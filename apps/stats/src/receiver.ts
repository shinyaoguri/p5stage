/**
 * 研究用の統計の受け口 (#824 / ADR 0126 決定 6)。
 *
 * `POST /v1/events` に、計測定義の版と許した計測だけを受けて、区分ごとに +1 する。
 *
 * - 断るもの: メソッド・パス違い、クエリ付き、本体のオリジン以外からの送信 (作品の iframe は
 *   別オリジンなのでここで落ちる — 要件 5.1)、上限を超える本文、検証を通らない本文
 * - **本文とヘッダーはどの場合も記録しない。** `console` を使わず、例外の中身も応答に出さない
 * - 応答は本文を持たない。送る側は `sendBeacon` で、応答を読まない
 * - `accepting` が偽の間は、検証だけして数えない (倫理審査で確かめるまでの受け口側の止め —
 *   ADR 0126 決定 8)
 * - EU・EEA と国の分からない接続からの送信も、検証だけして数えない (ADR 0815 決定 1)
 *
 * DO・binding には依らず、依存を引数で受ける (単体テストから呼べるように)。
 */

import {
  STATS_EVENT_PATH,
  STATS_MAX_BODY_BYTES,
  isResearchRegion,
  parseStatsEvent,
} from "@p5stage/shared";

import {
  bucketsFor,
  isLikelyAutomated,
  monthJst,
  type StatsBucket,
  type StatsGeo,
} from "./classify";

/** 連打を抑える rate limiting binding の形。 */
export interface StatsRateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface ReceiverDeps {
  /** 送信を受ける本体のオリジン (`https://p5stage.org`)。 */
  readonly webOrigin: string;
  /** 数えるか。偽なら検証だけして 204 を返す。 */
  readonly accepting: boolean;
  readonly limiter?: StatsRateLimiter;
  /** 月ごとの累計に区分の列を足す。 */
  readonly tally: (month: string, buckets: StatsBucket[]) => Promise<void>;
  readonly now: () => Date;
}

/**
 * `STATS_ACCEPTING` を読む。ちょうど `"true"` のときだけ数える (書き損じは止める側へ倒す)。
 * `wrangler types` は vars をリテラル型にするので、文字列として受ける。
 */
export function readAccepting(value: string | undefined): boolean {
  return value?.trim() === "true";
}

function empty(status: number): Response {
  return new Response(null, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

/** 連打の判定。binding の不調では止めない (数え漏れより受け口の停止を避ける)。 */
export async function withinLimit(
  limiter: StatsRateLimiter | undefined,
  key: string | null
): Promise<boolean> {
  if (!limiter || !key) return true;
  try {
    return (await limiter.limit({ key })).success;
  } catch {
    return true;
  }
}

/** 本文を上限まで読む。超えたら `null`。 */
async function readBody(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (declared > STATS_MAX_BODY_BYTES) return null;
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength > STATS_MAX_BODY_BYTES) return null;
  return new TextDecoder().decode(bytes);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function handleStatsRequest(
  request: Request,
  deps: ReceiverDeps,
  geo: StatsGeo = {}
): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== STATS_EVENT_PATH) return empty(404);
  if (request.method !== "POST") return empty(405);
  if (url.search !== "") return empty(400);
  if (request.headers.get("Origin") !== deps.webOrigin) return empty(403);

  const text = await readBody(request);
  if (text === null) return empty(413);
  const event = parseStatsEvent(parseJson(text));
  if (event === null) return empty(400);

  const userAgent = request.headers.get("User-Agent") ?? "";
  if (
    !deps.accepting ||
    !isResearchRegion(geo) ||
    isLikelyAutomated(userAgent)
  ) {
    return empty(204);
  }
  if (
    !(await withinLimit(deps.limiter, request.headers.get("CF-Connecting-IP")))
  ) {
    return empty(429);
  }

  try {
    await deps.tally(monthJst(deps.now()), bucketsFor(event, geo, userAgent));
  } catch {
    // 数え損ねても送る側にできることは無い。中身は残さず 503 だけ返す。
    return empty(503);
  }
  return empty(204);
}
